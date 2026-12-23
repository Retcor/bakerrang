import express from 'express'
import { noStore } from '../middleware/contentSecurity.js'
import { sharedLimiter } from '../middleware/security.js'
import { getSharedRecording, getSharedStory } from '../services/storyShareService.js'

// Read without signing in. Read-only, and it never reaches an AI or speech provider.
const router = express.Router()

router.use(noStore, (req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex')
  next()
}, sharedLimiter)

// One answer for malformed, unknown and turned-off links alike.
const notFound = (res) => res.status(404).json({ error: 'Not found' })

const handle = (load, send) => async (req, res) => {
  try {
    const found = await load(req.params)
    if (!found) return notFound(res)
    send(req, res, found)
  } catch (error) {
    // Fixed shape: the link itself must not reach a log.
    console.error('[shared-story] failed', { code: error?.code, name: error?.name })
    res.status(500).json({ error: 'Failed to load shared story' })
  }
}

const recording = ({ shareId, page }) => getSharedRecording(shareId, page)

// Safari asks for audio in ranges and will not play without them.
const sendAudio = (req, res, { audio }) => {
  res.setHeader('Content-Type', 'audio/mpeg')
  res.setHeader('Accept-Ranges', 'bytes')
  const ranges = req.headers.range ? req.range(audio.length) : undefined
  if (ranges === -1) {
    res.setHeader('Content-Range', `bytes */${audio.length}`)
    res.statusCode = 416
    return res.end()
  }
  let body = audio
  if (ranges?.type === 'bytes' && ranges.length === 1) {
    const [{ start, end }] = ranges
    body = audio.subarray(start, end + 1)
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${audio.length}`)
  }
  res.setHeader('Content-Length', body.length)
  res.end(body)
}

router.get('/:shareId', handle(({ shareId }) => getSharedStory(shareId), (req, res, story) => res.json(story)))
router.get('/:shareId/pages/:page/audio', handle(recording, sendAudio))
router.get('/:shareId/pages/:page/timings', handle(recording, (req, res, { words, starts }) => res.json({ words, starts, done: true })))

router.use((req, res) => notFound(res))
// A link that cannot even be decoded is just another bad link.
router.use((error, req, res, next) => error.status === 400 || error instanceof URIError ? notFound(res) : next(error))

export default router
