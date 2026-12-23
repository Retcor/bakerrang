// A story's backgrounds and timed effects, one document per story.
import { db } from '../client/firestoreClient.js'
import { displayText } from '../domain/narration.js'
import { sanitizeSounds } from '../domain/storySounds.js'
import { logProviderError } from '../logging/providerError.js'
import { chooseSounds } from './chatgptService.js'
import { SOUNDS, httpError, ownedStory, textHash } from './storyRecordingService.js'
import { generateSound } from './textToSpeechService.js'

const STORIES = 'storybooks'
const STORY_ID = /^[A-Za-z0-9-]{1,64}$/
// Everything fits in one Firestore document, which holds at most 1 MiB.
const MAX_BYTES = 900 * 1024
const BACKGROUND_SECONDS = 10
// The provider account allows four requests at once.
const AT_ONCE = 3
let firestore = db

export const _setDb = (nextDb) => {
  firestore = nextDb || db
}

const pageTexts = (story) => (story.pages || []).map((page) => displayText(page?.reply))
const hashOf = (story) => textHash(JSON.stringify(pageTexts(story)))

// The stored sounds if they were made from the story's current words, else null.
export const findSounds = async (database, storyId, story, read = (ref) => ref.get()) => {
  const stored = (await read(database.collection(SOUNDS).doc(storyId))).data()
  return stored?.userId === story.userId && stored.textHash === hashOf(story) ? stored : null
}

const base64 = (bytes) => Buffer.from(bytes).toString('base64')

// Older documents hold one `ambience` for the whole story instead of backgrounds.
const backgroundsOf = (stored, story) =>
  stored.backgrounds || [{ pages: story.pages.map((page, index) => index + 1), audio: stored.ambience }]

export const toSounds = (stored, story) => stored && {
  backgrounds: backgroundsOf(stored, story).map(({ pages, audio }) => ({ pages, audio: base64(audio) })),
  effects: stored.effects.map(({ page, word, strength, audio }) => ({ page, word, strength, audio: base64(audio) }))
}

const readOwned = async (userId, storyId) => {
  if (!STORY_ID.test(storyId)) throw httpError(404, 'Story not found')
  return ownedStory(await firestore.collection(STORIES).doc(storyId).get(), userId)
}

export const getSounds = async (userId, storyId) => {
  const story = await readOwned(userId, storyId)
  return toSounds(await findSounds(firestore, storyId, story), story)
}

// Buffers in the order asked for; a failed effect is a gap. The first `required`
// requests are the backgrounds: without all of them nothing is worth keeping.
const generateAll = async (requests, required, signal) => {
  const audio = []
  let next = 0
  let failed = false
  const worker = async () => {
    while (next < requests.length && !failed && !signal?.aborted) {
      const index = next++
      try {
        audio[index] = await generateSound({ ...requests[index], signal })
      } catch (error) {
        if (signal?.aborted) return
        logProviderError('story-sounds', error)
        if (index < required) failed = true
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return audio
}

const generate = async (texts, signal) => {
  const { backgrounds, effects } = sanitizeSounds(await chooseSounds(texts, { signal }), texts)
  signal?.throwIfAborted()
  const made = await generateAll([
    ...backgrounds.map(({ sound }) => ({ text: `${sound}. No voices, no music.`, seconds: BACKGROUND_SECONDS, loop: true })),
    ...effects.map(({ sound, seconds }) => ({ text: sound, seconds, loop: false }))
  ], backgrounds.length, signal)
  signal?.throwIfAborted()

  let size = 0
  const loops = backgrounds.map(({ pages }, index) => {
    const audio = made[index]
    if (!audio?.length || size + audio.length > MAX_BYTES) throw new Error('A background could not be made')
    size += audio.length
    return { pages, audio }
  })
  const kept = []
  effects.forEach(({ page, word, strength }, index) => {
    const audio = made[backgrounds.length + index]
    if (!audio?.length || size + audio.length > MAX_BYTES) return
    size += audio.length
    kept.push({ page, word, strength, audio })
  })
  if (!size) throw new Error('No sounds were made')
  return { backgrounds: loops, effects: kept }
}

export const makeSounds = async (userId, storyId, { replace = false, signal } = {}) => {
  const story = await readOwned(userId, storyId)
  if (!replace) {
    const existing = await findSounds(firestore, storyId, story)
    if (existing) return toSounds(existing, story)
  }
  signal?.throwIfAborted()

  let made
  try {
    made = await generate(pageTexts(story), signal)
  } catch (error) {
    if (signal?.aborted) throw error
    logProviderError('story-sounds', error)
    throw httpError(502, 'Sounds could not be made')
  }

  return firestore.runTransaction(async (transaction) => {
    const current = ownedStory(await transaction.get(firestore.collection(STORIES).doc(storyId)), userId)
    if (hashOf(current) !== hashOf(story)) throw httpError(409, 'The story changed. Try again.')
    if (!replace) {
      // Someone else's save may have landed meanwhile; keep that one.
      const landed = await findSounds(firestore, storyId, current, (ref) => transaction.get(ref))
      if (landed) return toSounds(landed, current)
    }
    const stored = { userId, storyId, textHash: hashOf(current), ...made, createdAt: new Date().toISOString() }
    transaction.set(firestore.collection(SOUNDS).doc(storyId), stored)
    return toSounds(stored, current)
  })
}
