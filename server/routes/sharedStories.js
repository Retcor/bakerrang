import express from 'express'
import { noStore } from '../middleware/contentSecurity.js'
import { sharedLimiter } from '../middleware/security.js'
import { getSharedRecording, getSharedSounds, getSharedStory } from '../services/storyShareService.js'
import { sendAudio } from './sendAudio.js'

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

router.get('/:shareId', handle(({ shareId }) => getSharedStory(shareId), (req, res, story) => res.json(story)))
router.get('/:shareId/sounds', handle(({ shareId }) => getSharedSounds(shareId), (req, res, sounds) => res.json(sounds)))
router.get('/:shareId/pages/:page/audio', handle(recording, sendAudio))
router.get('/:shareId/pages/:page/timings', handle(recording, (req, res, { words, starts }) => res.json({ words, starts, done: true })))

router.use((req, res) => notFound(res))
// A link that cannot even be decoded is just another bad link.
router.use((error, req, res, next) => error.status === 400 || error instanceof URIError ? notFound(res) : next(error))

export default router
