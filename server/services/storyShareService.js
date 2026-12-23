import { createHash, randomBytes } from 'node:crypto'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { db, userCanAccess } from '../client/firestoreClient.js'
import { displayText, speakableText } from '../domain/narration.js'
import { createWordTracker } from '../domain/narrationWords.js'
import { validVoiceId } from '../domain/voice.js'
import { logProviderError } from '../logging/providerError.js'
import { NarrationStream } from './narrationStream.js'
import { usableAlignment } from './narrationTimingService.js'
import { RECORDINGS, recordingId, shareFields } from './storyRecordingService.js'
import { streamStoryNarration } from './textToSpeechService.js'

const STORIES = 'storybooks'
const STORY_ID = /^[A-Za-z0-9-]{1,64}$/
const SHARE_ID = /^[A-Za-z0-9_-]{32}$/
const PAGE_NUMBER = /^[1-9]\d?$/
// A Firestore document holds at most 1 MiB, words and timings included.
export const AUDIO_MAX_BYTES = 900 * 1024
const HIGH_QUALITY_MAX_CHARS = 1200
let firestore = db

export const _setDb = (nextDb) => {
  firestore = nextDb || db
}

const httpError = (status, message) => Object.assign(new Error(message), { status })

const textHash = (text) => createHash('sha256').update(text).digest('hex')

const storyRef = (storyId) => firestore.collection(STORIES).doc(storyId)
const voiceRef = (voiceId) => firestore.collection('voices').doc(voiceId)
const recordingRef = (storyId, page) => firestore.collection(RECORDINGS).doc(recordingId(storyId, page))

const ownedStory = (snapshot, userId) => {
  if (!snapshot.exists || snapshot.data()?.userId !== userId) throw httpError(404, 'Story not found')
  return snapshot.data()
}

const requireStoryId = (storyId) => {
  if (!STORY_ID.test(storyId)) throw httpError(404, 'Story not found')
}

const requireShare = (story) => {
  if (!story.shareId) throw httpError(409, 'Share this story first')
}

const shareState = (story) => ({
  shareId: story.shareId,
  readAloud: story.shareReadAloud === true,
  voiceId: story.shareVoiceId || null
})

const isCurrent = (recording, { userId, voiceId, text }) =>
  recording?.userId === userId && recording.voiceId === voiceId && recording.textHash === textHash(text)

export const createShare = async (userId, storyId) => {
  requireStoryId(storyId)
  const ref = storyRef(storyId)
  return firestore.runTransaction(async (transaction) => {
    const story = ownedStory(await transaction.get(ref), userId)
    if (story.shareId) return shareState(story)
    const changes = { shareId: randomBytes(24).toString('base64url'), shareReadAloud: false }
    transaction.set(ref, changes, { merge: true })
    return shareState({ ...story, ...changes })
  })
}

// Recordings are kept, so sharing the story again costs nothing to record.
export const stopSharing = async (userId, storyId) => {
  requireStoryId(storyId)
  const ref = storyRef(storyId)
  await firestore.runTransaction(async (transaction) => {
    const story = ownedStory(await transaction.get(ref), userId)
    const kept = { ...story }
    for (const key of Object.keys(shareFields(story))) delete kept[key]
    transaction.set(ref, kept)
  })
}

export const setShareReadAloud = async (userId, storyId, input) => {
  requireStoryId(storyId)
  const { readAloud, voiceId: requested } = input || {}
  if (typeof readAloud !== 'boolean') throw httpError(400, 'Invalid sharing request')
  if (requested !== undefined && !validVoiceId(requested)) throw httpError(400, 'Invalid sharing request')
  const ref = storyRef(storyId)

  return firestore.runTransaction(async (transaction) => {
    const story = ownedStory(await transaction.get(ref), userId)
    requireShare(story)
    let changes = { shareReadAloud: false }
    if (readAloud) {
      const voiceId = requested || story.shareVoiceId
      if (!validVoiceId(voiceId)) throw httpError(400, 'Invalid sharing request')
      const voice = await transaction.get(voiceRef(voiceId))
      if (!voice.exists || voice.data().userId !== userId) throw httpError(404, 'Voice not found')
      for (const [index, page] of (story.pages || []).entries()) {
        const text = speakableText(page)
        if (!text) continue
        const recording = await transaction.get(recordingRef(storyId, index + 1))
        if (!isCurrent(recording.data(), { userId, voiceId, text })) throw httpError(409, 'Record every page first')
      }
      changes = { shareReadAloud: true, shareVoiceId: voiceId }
    }
    transaction.set(ref, changes, { merge: true })
    return shareState({ ...story, ...changes })
  })
}

// Collects a whole page of narration. Anything short of a complete stream throws.
const generate = async (text, voiceId, signal) => {
  const outputFormat = text.length <= HIGH_QUALITY_MAX_CHARS ? 'mp3_44100_64' : 'mp3_44100_32'
  const { data: source } = await streamStoryNarration(text, voiceId, { signal, outputFormat })

  const tracker = createWordTracker()
  const words = []
  const starts = []
  const append = (completed) => {
    for (const { word, start } of completed) {
      words.push(word)
      starts.push(Math.round(start * 1000) / 1000)
    }
  }
  // After a gap the word boundaries can no longer be trusted.
  let broken = false
  const speech = new NarrationStream({
    onAlignment: (alignment) => {
      if (broken || !alignment) return
      if (!usableAlignment(alignment)) {
        broken = true
        return
      }
      append(tracker.push(alignment.characters, alignment.character_start_times_seconds))
    },
    onEnd: () => { if (!broken) append(tracker.flush()) }
  })

  const chunks = []
  let size = 0
  const sink = new Writable({
    write (chunk, encoding, callback) {
      size += chunk.length
      if (size > AUDIO_MAX_BYTES) return callback(httpError(413, 'This page is too long to record'))
      chunks.push(chunk)
      callback()
    }
  })

  await pipeline(source, speech, sink, { signal })
  if (!size) throw new Error('Narration was empty')
  return { audio: Buffer.concat(chunks), words, starts }
}

export const recordSharedPage = async (userId, storyId, { page, voiceId, signal }) => {
  requireStoryId(storyId)
  const story = ownedStory(await storyRef(storyId).get(), userId)
  if (!story.pages?.[page - 1]) throw httpError(400, 'Invalid recording request')
  requireShare(story)
  if (!await userCanAccess(userId, voiceId, 'voices')) throw httpError(404, 'Voice not found')

  const text = speakableText(story.pages[page - 1])
  if (!text) return { recorded: false }
  const existing = await recordingRef(storyId, page).get()
  if (isCurrent(existing.data(), { userId, voiceId, text })) return { recorded: false }
  signal?.throwIfAborted()

  let recording
  try {
    recording = await generate(text, voiceId, signal)
  } catch (error) {
    error.response?.data?.destroy?.()
    if (signal?.aborted || error.status === 413) throw error
    logProviderError('story-recording', error)
    throw httpError(502, 'Recording failed')
  }

  // The story or the voice may have gone while the page was being read.
  await firestore.runTransaction(async (transaction) => {
    const current = ownedStory(await transaction.get(storyRef(storyId)), userId)
    requireShare(current)
    const voice = await transaction.get(voiceRef(voiceId))
    if (!voice.exists || voice.data().userId !== userId) throw httpError(404, 'Voice not found')
    transaction.set(recordingRef(storyId, page), {
      userId, storyId, page, voiceId, textHash: textHash(text), ...recording, createdAt: new Date().toISOString()
    })
    // Pages in two voices are never published together.
    if (current.shareReadAloud && current.shareVoiceId !== voiceId) {
      transaction.set(storyRef(storyId), { shareReadAloud: false }, { merge: true })
    }
  })
  return { recorded: true }
}

// Everything below is public. Nothing here may generate audio or call a provider.

const findShared = async (shareId) => {
  if (!SHARE_ID.test(shareId)) return null
  const snapshot = await firestore.collection(STORIES).where('shareId', '==', shareId).limit(1).get()
  const document = snapshot.docs[0]
  return document ? { id: document.id, story: document.data() } : null
}

// Checked against the voice record too, so a deleted voice is never heard.
const canReadAloud = async (story) => {
  if (story.shareReadAloud !== true || !validVoiceId(story.shareVoiceId)) return false
  const voice = await voiceRef(story.shareVoiceId).get()
  return voice.exists && voice.data().userId === story.userId
}

// Built field by field: nothing else about the story or its owner is public.
export const getSharedStory = async (shareId) => {
  const found = await findShared(shareId)
  if (!found) return null
  const { story } = found
  return {
    title: typeof story.title === 'string' && story.title.trim() ? story.title.trim() : 'Untitled story',
    createdAt: typeof story.createdAt === 'string' ? story.createdAt : '',
    readAloud: await canReadAloud(story),
    pages: (Array.isArray(story.pages) ? story.pages : []).map((page) => ({
      text: displayText(page?.reply),
      image: page?.image || null
    }))
  }
}

export const getSharedRecording = async (shareId, pageNumber) => {
  if (!PAGE_NUMBER.test(pageNumber)) return null
  const found = await findShared(shareId)
  if (!found || !await canReadAloud(found.story)) return null
  const { id, story } = found
  const text = speakableText(story.pages?.[pageNumber - 1])
  if (!text) return null
  const recording = (await recordingRef(id, Number(pageNumber)).get()).data()
  if (!isCurrent(recording, { userId: story.userId, voiceId: story.shareVoiceId, text })) return null
  return { audio: Buffer.from(recording.audio), words: recording.words, starts: recording.starts }
}
