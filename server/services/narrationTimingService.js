import { createHash } from 'node:crypto'
import { db } from '../client/firestoreClient.js'
import { createWordTracker } from '../domain/narrationWords.js'
import { logProviderError } from '../logging/providerError.js'

// One document per user, overwritten by each play, so nothing accumulates.
const TIMINGS = 'narration_timings'
const FINISH_WAIT_MS = 2000
let firestore = db

export const _setDb = (nextDb) => {
  firestore = nextDb || db
}

export const playIdFor = (token) => createHash('sha256').update(token).digest('hex').slice(0, 32)

export const getNarrationTimings = async (userId, playId) => {
  const snapshot = await firestore.collection(TIMINGS).doc(userId).get()
  const data = snapshot.exists ? snapshot.data() : null
  if (!data || data.playId !== playId) return { words: [], starts: [], done: false }
  return { words: data.words, starts: data.starts, done: data.done }
}

export const usableAlignment = (alignment) => {
  const characters = alignment?.characters
  const times = alignment?.character_start_times_seconds
  return Array.isArray(characters) && Array.isArray(times) && characters.length === times.length &&
    characters.every((character) => typeof character === 'string') && times.every(Number.isFinite)
}

// Collects one play's word timings and saves them without ever holding up audio.
export const createTimingRecorder = (userId, playId, { finishWaitMs = FINISH_WAIT_MS } = {}) => {
  const ref = firestore.collection(TIMINGS).doc(userId)
  const tracker = createWordTracker()
  // Parallel arrays: Firestore does not allow arrays inside arrays.
  const words = []
  const starts = []
  let done = false
  let broken = false
  let aborted = false
  let dirty = false
  let warned = false
  let flight = null

  // One write at a time; whatever changed meanwhile goes in the next one.
  const drain = async () => {
    await null // lets `flight` be assigned before anything here can clear it
    while (dirty) {
      dirty = false
      try {
        await ref.set({ userId, playId, words: [...words], starts: [...starts], done, updatedAt: Date.now() })
      } catch (error) {
        if (!warned) logProviderError('narration-timings', error)
        warned = true
      }
    }
    flight = null
  }

  const save = () => {
    dirty = true
    flight ||= drain()
  }

  const append = (completed) => {
    for (const { word, start } of completed) {
      words.push(word)
      starts.push(Math.round(start * 1000) / 1000)
    }
    return completed.length
  }

  return {
    add (alignment) {
      if (aborted || broken || !alignment) return
      // After a gap the word boundaries can no longer be trusted.
      if (!usableAlignment(alignment)) {
        broken = true
        return
      }
      if (append(tracker.push(alignment.characters, alignment.character_start_times_seconds))) save()
    },
    // Resolves once the final state is saved, or after a short wait: Cloud Run
    // may throttle the CPU once the response has ended.
    async finish () {
      if (aborted) return
      if (!broken) append(tracker.flush())
      done = true
      save()
      let timer
      await Promise.race([flight, new Promise((resolve) => { timer = setTimeout(resolve, finishWaitMs) })])
      clearTimeout(timer)
    },
    abort () {
      aborted = true
      dirty = false
    }
  }
}
