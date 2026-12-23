import { useCallback, useEffect, useRef, useState } from 'react'

const readVoice = (storage) => {
  try { return storage.getItem('sb.voice') } catch { return null }
}

const playbackError = () => new Error('Could not read this page aloud')

// Word timings arrive while the audio streams, so they are polled: quickly
// until the first words show up, then more slowly until the server is done.
const FIRST_POLL_MS = 500
const POLL_MS = 1200
const MAX_POLL_FAILURES = 5
const MAX_POLLS = 500

// status: idle -> loading (pressed play, no audio yet) -> playing <-> paused.
// A failure returns to idle with `error` set.
export const useNarration = ({ api, storyId, page, audioFactory = () => new Audio(), storage = globalThis.localStorage }) => {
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

  const cancel = useCallback((updateState) => {
    playbackRef.current += 1
    requestRef.current?.abort()
    requestRef.current = null
    clearTimeout(pollRef.current)
    const audio = audioRef.current
    audioRef.current = null
    if (audio) {
      audio.onplaying = null
      audio.onpause = null
      audio.onended = null
      audio.onerror = null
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
  }, [])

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
  const followTimings = useCallback((source, signal, playback) => {
    let received = 0
    let failures = 0
    let polls = 0
    const poll = async () => {
      let data = null
      try {
        data = await api.narrationTimings(source, { signal })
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
  }, [api])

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

  const start = useCallback(async (selectedVoice = voiceId) => {
    if (!selectedVoice) return
    try { storage.setItem('sb.voice', selectedVoice) } catch {}
    setVoiceId(selectedVoice)
    stop()
    const playback = playbackRef.current
    const controller = new AbortController()
    requestRef.current = controller
    setStatus('loading')
    let source
    try {
      source = await api.narrationUrl(storyId, page, selectedVoice, { signal: controller.signal })
    } catch (nextError) {
      if (playback === playbackRef.current) fail(nextError)
      return
    }
    if (playback !== playbackRef.current) return
    const audio = audioFactory()
    audioRef.current = audio
    const current = () => playback === playbackRef.current
    audio.src = source
    let following = false
    audio.onplaying = () => {
      if (!current()) return
      setStatus('playing')
      if (following) return
      following = true
      followTimings(source, controller.signal, playback)
    }
    // Also covers pauses we did not ask for, such as media keys or an unplugged headset.
    audio.onpause = () => { if (current() && !audio.ended) setStatus('paused') }
    audio.onended = () => { if (current()) stop() }
    audio.onerror = () => { if (current()) fail(playbackError()) }
    play(audio, playback)
  }, [api, audioFactory, fail, followTimings, page, play, stop, storage, storyId, voiceId])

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

  useEffect(() => {
    stop()
  }, [page, storyId, stop])

  useEffect(() => () => cancel(false), [cancel])

  return { voices, voicesStatus, voiceId, status, error, timings, getTime, loadVoices, start, pause, resume, stop }
}
