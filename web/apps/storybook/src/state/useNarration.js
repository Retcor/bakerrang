import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { liveNarration } from './narrationSources.js'
import { useWakeLock } from './useWakeLock.js'

const readVoice = (storage) => {
  try { return storage.getItem('sb.voice') } catch { return null }
}

const readKeepReading = (storage) => {
  try { return storage.getItem('sb.keepReading') === 'true' } catch { return false }
}

const playbackError = () => new Error('Could not read this page aloud')

// Word timings arrive while the audio streams, so they are polled: quickly
// until the first words show up, then more slowly until the server is done.
const FIRST_POLL_MS = 500
const POLL_MS = 1200
const MAX_POLL_FAILURES = 5
const MAX_POLLS = 500

// status: idle -> loading (pressed play, no audio yet) -> playing <-> paused.
// A failure returns to idle with `error` set. With Keep reading on, the end of a
// page calls `onAdvance` and reading carries on there, through 'loading'.
export const useNarration = ({ api, source, storyId, page, total = 1, onAdvance, audioFactory = () => new Audio(), storage = globalThis.localStorage }) => {
  const narrationSource = useMemo(() => source || liveNarration(api, storyId), [api, source, storyId])
  const [keepReading, setKeepReadingState] = useState(() => readKeepReading(storage))
  const [voices, setVoices] = useState(null)
  const [voicesStatus, setVoicesStatus] = useState('idle')
  const [voiceId, setVoiceId] = useState(() => readVoice(storage))
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState(null)
  const [timings, setTimings] = useState(null)
  const audioRef = useRef(null)
  const requestRef = useRef(null)
  const playbackRef = useRef(0)
  const pollRef = useRef(null)
  // The page Keep reading turned to by itself, until the page change arrives.
  const continuationRef = useRef(null)
  const beginRef = useRef(null)
  // Read when a page ends, which may be long after playback started.
  const latest = useRef({})
  latest.current = { keepReading, page, total, onAdvance }

  // Ends the current playback but leaves the audio element as it is.
  const release = useCallback(() => {
    playbackRef.current += 1
    requestRef.current?.abort()
    requestRef.current = null
    clearTimeout(pollRef.current)
    const audio = audioRef.current
    if (!audio) return
    audio.onplaying = null
    audio.onpause = null
    audio.onended = null
    audio.onerror = null
  }, [])

  const cancel = useCallback((updateState) => {
    continuationRef.current = null
    release()
    const audio = audioRef.current
    audioRef.current = null
    if (audio) {
      audio.pause()
      audio.removeAttribute?.('src')
      audio.src = ''
      audio.load?.()
    }
    if (updateState) {
      setStatus('idle')
      setError(null)
      setTimings(null)
    }
  }, [release])

  const stop = useCallback(() => cancel(true), [cancel])

  const fail = useCallback((nextError) => {
    cancel(true)
    setError(nextError)
  }, [cancel])

  // play() rejects with AbortError when a pause overtakes it, which is not a failure.
  const play = useCallback((audio, playback) => {
    Promise.resolve(audio.play()).catch((nextError) => {
      if (playback !== playbackRef.current || nextError?.name === 'AbortError') return
      fail(nextError)
    })
  }, [fail])

  // A failure here only costs the highlighting, so it is never surfaced.
  const followTimings = useCallback((readTimings, signal, playback) => {
    let received = 0
    let failures = 0
    let polls = 0
    const poll = async () => {
      let data = null
      try {
        data = await readTimings({ signal })
        failures = 0
      } catch {
        failures += 1
      }
      if (playback !== playbackRef.current) return
      if (data?.words?.length > received) {
        received = data.words.length
        setTimings({ words: data.words, starts: data.starts })
      }
      polls += 1
      if (data?.done || failures >= MAX_POLL_FAILURES || polls >= MAX_POLLS) return
      pollRef.current = setTimeout(poll, received ? POLL_MS : FIRST_POLL_MS)
    }
    poll()
  }, [])

  const loadVoices = useCallback(async () => {
    if (voicesStatus === 'ready') return voices
    setVoicesStatus('loading')
    try {
      const loaded = await api.listVoices()
      setVoices(loaded)
      const preferred = loaded.find((voice) => voice.id === readVoice(storage)) || loaded.find((voice) => voice.isPrimary) || loaded[0]
      if (preferred) setVoiceId(preferred.id)
      setVoicesStatus('ready')
      return loaded
    } catch (nextError) {
      setError(nextError)
      setVoicesStatus('error')
      return null
    }
  }, [api, storage, voices, voicesStatus])

  // `reused` is the element already playing: iPhone and Safari only let an
  // element that a tap started play again without another one.
  const begin = useCallback(async (voice, targetPage, reused) => {
    const playback = playbackRef.current
    const controller = new AbortController()
    requestRef.current = controller
    setStatus('loading')
    let opened
    try {
      opened = await narrationSource.open(targetPage, voice, { signal: controller.signal })
    } catch (nextError) {
      if (playback === playbackRef.current) fail(nextError)
      return
    }
    if (playback !== playbackRef.current) return
    const audio = reused || audioFactory()
    audioRef.current = audio
    const current = () => playback === playbackRef.current
    audio.src = opened.url
    let following = false
    audio.onplaying = () => {
      if (!current()) return
      setStatus('playing')
      if (following) return
      following = true
      followTimings(opened.timings, controller.signal, playback)
    }
    // Also covers pauses we did not ask for, such as media keys or an unplugged headset.
    audio.onpause = () => { if (current() && !audio.ended) setStatus('paused') }
    audio.onended = () => {
      if (!current()) return
      const { keepReading, page, total, onAdvance } = latest.current
      if (!keepReading || !onAdvance || page >= total) return stop()
      release()
      setStatus('loading')
      setTimings(null)
      continuationRef.current = { storyId, page: page + 1, voice }
      onAdvance(page + 1)
    }
    audio.onerror = () => { if (current()) fail(playbackError()) }
    play(audio, playback)
  }, [audioFactory, fail, followTimings, narrationSource, play, release, stop, storyId])
  beginRef.current = begin

  const start = useCallback((selectedVoice = voiceId) => {
    if (narrationSource.needsVoice) {
      if (!selectedVoice) return
      try { storage.setItem('sb.voice', selectedVoice) } catch {}
      setVoiceId(selectedVoice)
    }
    stop()
    return begin(selectedVoice, page)
  }, [begin, narrationSource, page, stop, storage, voiceId])

  const setKeepReading = useCallback((next) => {
    try { storage.setItem('sb.keepReading', String(next)) } catch {}
    setKeepReadingState(next)
  }, [storage])

  const pause = useCallback(() => {
    if (!audioRef.current) return
    audioRef.current.pause()
    setStatus('paused')
  }, [])

  const resume = useCallback(() => {
    if (!audioRef.current) return
    setStatus('playing')
    play(audioRef.current, playbackRef.current)
  }, [play])

  // Read on demand, so that the page does not re-render as the audio advances.
  const getTime = useCallback(() => audioRef.current?.currentTime ?? 0, [])

  // Any page or story change ends reading, except the turn Keep reading made.
  useEffect(() => {
    const next = continuationRef.current
    continuationRef.current = null
    if (next && next.page === page && next.storyId === storyId) beginRef.current(next.voice, page, audioRef.current)
    else stop()
  }, [page, storyId, stop])

  useEffect(() => () => cancel(false), [cancel])

  useWakeLock(keepReading && (status === 'playing' || status === 'loading'))

  return { voices, voicesStatus, voiceId, status, error, timings, keepReading, setKeepReading, getTime, loadVoices, start, pause, resume, stop }
}
