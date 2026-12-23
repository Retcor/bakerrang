// Saved readings, one document per story page and voice. The database is passed
// in so that story and voice deletion can use their own.
import { createHash } from 'node:crypto'
import { speakableText } from '../domain/narration.js'
import { createWordTracker } from '../domain/narrationWords.js'
import { usableAlignment } from './narrationTimingService.js'

export const RECORDINGS = 'story_recordings'
export const SOUNDS = 'story_sounds'
// A Firestore document holds at most 1 MiB, words and timings included.
export const AUDIO_MAX_BYTES = 900 * 1024
const STORIES = 'storybooks'
const SHARE_FIELDS = ['shareId', 'shareReadAloud', 'shareVoiceId']

export const httpError = (status, message) => Object.assign(new Error(message), { status })

export const textHash = (text) => createHash('sha256').update(text).digest('hex')

export const ownedStory = (snapshot, userId) => {
  if (!snapshot.exists || snapshot.data()?.userId !== userId) throw httpError(404, 'Story not found')
  return snapshot.data()
}

export const shareFields = (story) => Object.fromEntries(
  SHARE_FIELDS.filter((key) => story?.[key] !== undefined).map((key) => [key, story[key]]))

const recordingId = (storyId, page, voiceId) => `${storyId}_${page}_${voiceId}`

const isCurrent = (recording, { userId, voiceId, text }) =>
  recording?.userId === userId && recording.voiceId === voiceId && recording.textHash === textHash(text)

// The reading of this exact text in this voice, or null. Readings saved before
// there was one per voice have no voice in their id.
export const findRecording = async (database, wanted, read = (ref) => ref.get()) => {
  const { storyId, page, voiceId } = wanted
  for (const id of [recordingId(storyId, page, voiceId), `${storyId}_${page}`]) {
    const recording = (await read(database.collection(RECORDINGS).doc(id))).data()
    if (isCurrent(recording, wanted)) return recording
  }
  return null
}

// Gathers one page's audio and word timings from the provider's stream.
export const createRecordingCollector = () => {
  const tracker = createWordTracker()
  const words = []
  const starts = []
  const chunks = []
  let size = 0
  // After a gap the word boundaries can no longer be trusted.
  let broken = false
  const append = (completed) => {
    for (const { word, start } of completed) {
      words.push(word)
      starts.push(Math.round(start * 1000) / 1000)
    }
  }
  return {
    // False once the page is too big to keep; nothing more is held after that.
    audio (chunk) {
      size += chunk.length
      if (size <= AUDIO_MAX_BYTES) {
        chunks.push(chunk)
        return true
      }
      chunks.length = 0
      return false
    },
    alignment (alignment) {
      if (broken || !alignment) return
      if (!usableAlignment(alignment)) {
        broken = true
        return
      }
      append(tracker.push(alignment.characters, alignment.character_start_times_seconds))
    },
    end () {
      if (!broken) append(tracker.flush())
    },
    // Null when there is nothing that can be kept.
    result () {
      return size && size <= AUDIO_MAX_BYTES ? { audio: Buffer.concat(chunks), words, starts } : null
    }
  }
}

// The story or the voice may have gone, or the words changed, while the page was
// being read. `check` can refuse the story for reasons of its own.
export const saveRecording = (database, { userId, storyId, page, voiceId, text }, recording, check = () => {}) =>
  database.runTransaction(async (transaction) => {
    const story = ownedStory(await transaction.get(database.collection(STORIES).doc(storyId)), userId)
    check(story)
    const voice = await transaction.get(database.collection('voices').doc(voiceId))
    if (!voice.exists || voice.data().userId !== userId) throw httpError(404, 'Voice not found')
    if (speakableText(story.pages?.[page - 1]) !== text) return
    transaction.set(database.collection(RECORDINGS).doc(recordingId(storyId, page, voiceId)), {
      userId, storyId, page, voiceId, textHash: textHash(text), ...recording, createdAt: new Date().toISOString()
    })
  })

const deleteRecordings = async (database, userId, field, value) => {
  const snapshot = await database.collection(RECORDINGS).where('userId', '==', userId).where(field, '==', value).get()
  await Promise.all(snapshot.docs.map((document) => database.collection(RECORDINGS).doc(document.id).delete()))
}

// Everything made from a story's words. The caller has checked who owns it.
export const deleteStoryRecordings = async (database, userId, storyId) => {
  await database.collection(SOUNDS).doc(storyId).delete()
  await deleteRecordings(database, userId, 'storyId', storyId)
}

// A deleted voice must stop being heard: read aloud goes off first, then the audio goes.
export const forgetVoiceRecordings = async (database, userId, voiceId) => {
  const stories = await database.collection(STORIES).where('userId', '==', userId).where('shareVoiceId', '==', voiceId).get()
  for (const document of stories.docs) {
    const ref = database.collection(STORIES).doc(document.id)
    await database.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref)
      // A merge would recreate a story deleted in the meantime.
      if (!snapshot.exists || snapshot.data().shareVoiceId !== voiceId) return
      transaction.set(ref, { shareReadAloud: false }, { merge: true })
    })
  }
  await deleteRecordings(database, userId, 'voiceId', voiceId)
}
