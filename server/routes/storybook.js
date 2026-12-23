import express from 'express'
import { pipeline } from 'node:stream'
import { userCanAccess } from '../client/firestoreClient.js'
import { speakableText } from '../domain/narration.js'
import { validVoiceId } from '../domain/voice.js'
import { logProviderError } from '../logging/providerError.js'
import { noStore, soundsLimiter, speechLimiter } from '../middleware/contentSecurity.js'
import { NarrationStream } from '../services/narrationStream.js'
import { createTimingRecorder, getNarrationTimings, playIdFor } from '../services/narrationTimingService.js'
import { createStorySpeechToken, readStorySpeechToken } from '../services/speechTokenService.js'
import { streamStoryNarration } from '../services/textToSpeechService.js'
import {
  deleteStorybook,
  getStorybook,
  getStorybooks,
  renameStorybook,
  saveStorybook
} from '../services/storybookService.js'
import { createRecordingCollector } from '../services/storyRecordingService.js'
import {
  createShare, findPageRecording, recordSharedPage, savePageRecording, setShareReadAloud, stopSharing
} from '../services/storyShareService.js'
import { getSounds, makeSounds } from '../services/storySoundService.js'
import { sendAudio } from './sendAudio.js'

const router = express.Router()
// How long a finished reading may hold the response open while it is saved.
const SAVE_WAIT_MS = 3000

const sendError = (res, error, fallback) => {
  if (error.status) return res.status(error.status).json({ error: error.message })
  console.error(error)
  return res.status(500).json({ error: fallback })
}

router.get('/', async (req, res) => {
  try {
    const summary = req.query.view === 'summary'
    if (summary) res.set('Cache-Control', 'no-store')
    res.json(await getStorybooks(req.user.id, { summary }))
  } catch (error) {
    sendError(res, error, 'Failed to fetch storybooks')
  }
})

router.post('/:id/narration-tokens', noStore, speechLimiter, async (req, res) => {
  const { voiceId, page } = req.body || {}
  const invalid = (field) => res.status(400).json({ error: 'Invalid narration request', field })
  if (!validVoiceId(voiceId)) return invalid('voiceId')
  if (!Number.isInteger(page) || page < 1) return invalid('page')

  try {
    const story = await getStorybook(req.user.id, req.params.id)
    if (!story.pages?.[page - 1]) return invalid('page')
    if (!await userCanAccess(req.user.id, voiceId, 'voices')) return res.status(404).json({ error: 'Voice not found' })
    const minted = createStorySpeechToken({ userId: req.user.id, voiceId, storyId: req.params.id, page })
    res.json({ url: `/storybook/narration/${minted.token}`, expiresAt: minted.expiresAt })
  } catch (error) {
    sendError(res, error, 'Narration failed')
  }
})

// The page a narration token is for, or null when there is nothing its user may hear.
const narratedPage = async (userId, { vid: voiceId, sid: storyId, p: page }) => {
  if (!await userCanAccess(userId, voiceId, 'voices')) return null
  const story = await getStorybook(userId, storyId)
  const text = speakableText(story.pages?.[page - 1])
  return text ? { userId, storyId, page, voiceId, text } : null
}

// Saved before the response ends, because Cloud Run may throttle the CPU after it.
const keepRecording = async (wanted, recording) => {
  if (!recording) return
  const saved = savePageRecording(wanted, recording)
    .catch((error) => logProviderError('story-recording-save', error))
  let timer
  await Promise.race([saved, new Promise((resolve) => { timer = setTimeout(resolve, SAVE_WAIT_MS) })])
  clearTimeout(timer)
}

router.get('/narration/:token', noStore, async (req, res) => {
  const notFound = () => res.status(404).json({ error: 'Narration not found' })
  const payload = readStorySpeechToken(req.params.token, { userId: req.user.id })
  if (!payload) return notFound()

  // Listen before any await: a listener who leaves must stop generation.
  const controller = new AbortController()
  res.on('close', () => { if (!res.writableFinished) controller.abort() })

  let wanted
  try {
    wanted = await narratedPage(req.user.id, payload)
    if (!wanted) return notFound()
    const recording = await findPageRecording(wanted)
    if (recording) return sendAudio(req, res, { audio: Buffer.from(recording.audio) })
  } catch (error) {
    if (error.status === 404) return notFound()
    return sendError(res, error, 'Narration failed')
  }
  if (controller.signal.aborted) return

  try {
    const { data: audio } = await streamStoryNarration(wanted.text, payload.vid, { signal: controller.signal })
    if (controller.signal.aborted) return audio.destroy()
    res.setHeader('Content-Type', 'audio/mpeg')
    const timing = createTimingRecorder(req.user.id, playIdFor(req.params.token))
    controller.signal.addEventListener('abort', timing.abort)
    const collector = createRecordingCollector()
    const speech = new NarrationStream({
      onAudio: collector.audio,
      onAlignment: (alignment) => {
        timing.add(alignment)
        collector.alignment(alignment)
      },
      // Reached only when the provider's stream completed cleanly.
      onEnd: () => {
        collector.end()
        return Promise.all([timing.finish(), keepRecording(wanted, collector.result())])
      }
    })
    // Listen before pipeline does: it closes the response on failure, which
    // would look like the listener leaving. One failure reaches both streams.
    let logged = false
    const logFailure = (error) => {
      if (logged || controller.signal.aborted) return
      logged = true
      logProviderError('story-narration', error)
    }
    audio.once('error', logFailure)
    speech.once('error', logFailure)
    // pipeline destroys every stream if any one fails or closes early.
    pipeline(audio, speech, res, () => {})
  } catch (error) {
    error.response?.data?.destroy?.()
    if (controller.signal.aborted) return
    logProviderError('story-narration', error)
    res.status(502).json({ error: 'Narration failed' })
  }
})

// Word timings for the play from the URL above, live or saved.
router.get('/narration/:token/timings', noStore, async (req, res) => {
  const payload = readStorySpeechToken(req.params.token, { userId: req.user.id })
  if (!payload) return res.status(404).json({ error: 'Narration not found' })
  try {
    const live = await getNarrationTimings(req.user.id, playIdFor(req.params.token))
    if (live.done || live.words.length) return res.json(live)
    const wanted = await narratedPage(req.user.id, payload).catch((error) => {
      if (error.status !== 404) throw error
      return null
    })
    const recording = wanted && await findPageRecording(wanted)
    res.json(recording ? { words: recording.words, starts: recording.starts, done: true } : live)
  } catch (error) {
    sendError(res, error, 'Narration failed')
  }
})

router.get('/:id/sounds', noStore, async (req, res) => {
  try {
    res.json({ sounds: await getSounds(req.user.id, req.params.id) })
  } catch (error) {
    sendError(res, error, 'Failed to fetch sounds')
  }
})

router.post('/:id/sounds', noStore, soundsLimiter, async (req, res) => {
  const { replace } = req.body || {}
  if (replace !== undefined && typeof replace !== 'boolean') {
    return res.status(400).json({ error: 'Invalid sounds request', field: 'replace' })
  }

  // Listen before any await: an owner who leaves must stop generation.
  const controller = new AbortController()
  res.on('close', () => { if (!res.writableFinished) controller.abort() })

  try {
    res.json({ sounds: await makeSounds(req.user.id, req.params.id, { replace, signal: controller.signal }) })
  } catch (error) {
    if (controller.signal.aborted) return
    sendError(res, error, 'Sounds could not be made')
  }
})

router.post('/:id/share', noStore, async (req, res) => {
  try {
    res.json(await createShare(req.user.id, req.params.id))
  } catch (error) {
    sendError(res, error, 'Failed to share storybook')
  }
})

router.post('/:id/share/recordings', noStore, speechLimiter, async (req, res) => {
  const { voiceId, page } = req.body || {}
  const invalid = (field) => res.status(400).json({ error: 'Invalid recording request', field })
  if (!validVoiceId(voiceId)) return invalid('voiceId')
  if (!Number.isInteger(page) || page < 1) return invalid('page')

  // Listen before any await: an owner who leaves must stop generation.
  const controller = new AbortController()
  res.on('close', () => { if (!res.writableFinished) controller.abort() })

  try {
    res.json(await recordSharedPage(req.user.id, req.params.id, { page, voiceId, signal: controller.signal }))
  } catch (error) {
    if (controller.signal.aborted) return
    sendError(res, error, 'Recording failed')
  }
})

router.patch('/:id/share', noStore, async (req, res) => {
  try {
    res.json(await setShareReadAloud(req.user.id, req.params.id, req.body))
  } catch (error) {
    sendError(res, error, 'Failed to update sharing')
  }
})

router.delete('/:id/share', noStore, async (req, res) => {
  try {
    await stopSharing(req.user.id, req.params.id)
    res.json({ success: true })
  } catch (error) {
    sendError(res, error, 'Failed to stop sharing')
  }
})

router.get('/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store')
    res.json(await getStorybook(req.user.id, req.params.id))
  } catch (error) {
    sendError(res, error, 'Failed to fetch storybook')
  }
})

router.post('/', async (req, res) => {
  try {
    res.json(await saveStorybook(req.user.id, req.body))
  } catch (error) {
    sendError(res, error, 'Failed to save storybook')
  }
})

router.patch('/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store')
    res.json(await renameStorybook(req.user.id, req.params.id, req.body))
  } catch (error) {
    sendError(res, error, 'Failed to rename storybook')
  }
})

router.delete('/:id', async (req, res) => {
  try {
    await deleteStorybook(req.user.id, req.params.id)
    res.json({ success: true })
  } catch (error) {
    sendError(res, error, 'Failed to delete storybook')
  }
})

export default router
