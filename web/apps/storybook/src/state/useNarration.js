import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { liveNarration } from './narrationSources.js'
import { createSoundPlayer } from './soundPlayer.js'
import { useWakeLock } from './useWakeLock.js'

const readVoice = (storage) => {
  try { return storage.getItem('sb.voice') } catch { return null }
}

const readKeepReading = (storage) => {
  try { return storage.getItem('sb.keepReading') === 'true' } catch { return false }
}

const readSounds = (storage, { soundsKey, soundsDefault }) => {
  try {
    const stored = storage.getItem(soundsKey)
    return stored === null ? soundsDefault : stored === 'true'
  } catch { return soundsDefault }
}

const BACKGROUNDS = ['off', 'low', 'normal']

const readBackground = (storage, { backgroundKey }) => {
  try {
    const stored = backgroundKey ? storage.getItem(backgroundKey) : null
    return BACKGROUNDS.includes(stored) ? stored : 'normal'
  } catch { return 'normal' }
}

// A moment of silence. iPhone and Safari only let an element that a tap started
// play later, and the sounds may take a while, so this is played in the tap.
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='

// How long reading waits for sounds: to fetch them, and to make new ones.
const FETCH_WAIT_MS = 8000
const MAKE_WAIT_MS = 60000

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
export const useNarration = ({ api, source, storyId, page, total = 1, onAdvance, audioFactory = () => new Audio(), storage = globalThis.localStorage, soundPlayerFactory = createSoundPlayer }) => {
  const narrationSource = useMemo(() => source || liveNarration(api, storyId), [api, source, storyId])
  const [keepReading, setKeepReadingState] = useState(() => readKeepReading(storage))
  const [voices, setVoices] = useState(null)
  const [voicesStatus, setVoicesStatus] = useState('idle')
  const [voiceId, setVoiceId] = useState(() => readVoice(storage))
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState(null)
  const [timings, setTimings] = useState(null)
  const [sounds, setSoundsState] = useState(() => readSounds(storage, narrationSource))
  const [background, setBackgroundState] = useState(() => readBackground(storage, narrationSource))
  const [preparing, setPreparing] = useState(false)
  const soundsRef = useRef(sounds)
  const timingsRef = useRef(null)
  const playerRef = useRef(null)
  playerRef.current ||= soundPlayerFactory()
  const player = playerRef.current
  // Decoded sounds by story, so that later pages and plays do not fetch again.
  const cacheRef = useRef(new Map())
  const prepareRef = useRef(null)
  // Set while the voice's element is in use for the page being read.
  const pageRef = useRef(null)
  const audioRef = useRef(null)
  const requestRef = useRef(null)
  const playbackRef = useRef(0)
  const pollRef = useRef(null)
  // The page Keep reading turned to by itself, until the page change arrives.
  const continuationRef = useRef(null)
  const beginRef = useRef(null)
  // Read when a page ends, which may be long after playback started.
  const latest = useRef({})
  latest.current = { keepReading, page, total, onAdvance, background }

  // Ends the current playback but leaves the audio element as it is.
  const release = useCallback(() => {
    playbackRef.current += 1
    requestRef.current?.abort()
    requestRef.current = null
    clearTimeout(pollRef.current)
    timingsRef.current = null
    pageRef.current = null
    const audio = audioRef.current
    if (!audio) return
    audio.onplaying = null
    audio.onpause = null
    audio.onended = null
    audio.onerror = null
    audio.onwaiting = null
  }, [])

  const cancel = useCallback((updateState) => {
    continuationRef.current = null
    release()
    player.stop()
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
      setPreparing(false)
    }
  }, [player, release])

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
        timingsRef.current = { words: data.words, starts: data.starts }
        setTimings(timingsRef.current)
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

  const playSounds = useCallback((set) => {
    const current = pageRef.current
    if (current && set) player.startPage(set, current.page, current.audio, () => timingsRef.current?.starts, latest.current.background)
  }, [player])

  // Resolves to the story's decoded sounds or null. They are an extra, so every
  // failure is silent and reading carries on without them.
  const prepareSounds = useCallback((signal) => {
    const cached = cacheRef.current.get(storyId)
    if (cached) return Promise.resolve(cached)
    const controller = new AbortController()
    prepareRef.current = controller
    const cancelPreparing = () => controller.abort()
    signal.addEventListener('abort', cancelPreparing)
    const givenUp = new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve(null)))
    let timer
    const giveUpIn = (ms) => {
      clearTimeout(timer)
      timer = setTimeout(cancelPreparing, ms)
    }
    const load = async () => {
      giveUpIn(FETCH_WAIT_MS)
      const loaded = await narrationSource.loadSounds({
        signal: controller.signal,
        onPreparing: () => {
          if (controller.signal.aborted) return
          giveUpIn(MAKE_WAIT_MS)
          setPreparing(true)
        }
      })
      const set = await player.load(loaded)
      if (set && !controller.signal.aborted) cacheRef.current.set(storyId, set)
      return set
    }
    return Promise.race([load().catch(() => null), givenUp]).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancelPreparing)
      if (prepareRef.current === controller) setPreparing(false)
    })
  }, [narrationSource, player, storyId])

  // `reused` is the element already playing: iPhone and Safari only let an
  // element that a tap started play again without another one. `prepare` is set
  // when a tap starts reading with sounds, which the voice then waits for.
  const begin = useCallback(async (voice, targetPage, reused, prepare) => {
    const playback = playbackRef.current
    const controller = new AbortController()
    requestRef.current = controller
    setStatus('loading')
    let opened
    try {
      const opening = narrationSource.open(targetPage, voice, { signal: controller.signal })
      opened = prepare ? (await Promise.all([opening, prepareSounds(controller.signal)]))[0] : await opening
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
    pageRef.current = { page: targetPage, audio }
    if (soundsRef.current) playSounds(cacheRef.current.get(storyId))
    audio.onplaying = () => {
      if (!current()) return
      player.speak()
      player.resume()
      setStatus('playing')
      if (following) return
      following = true
      followTimings(opened.timings, controller.signal, playback)
    }
    // Also covers pauses we did not ask for, such as media keys or an unplugged headset.
    audio.onpause = () => {
      if (!current() || audio.ended) return
      player.pause()
      setStatus('paused')
    }
    // A stalled voice holds the sounds too, so that they stay with their words.
    audio.onwaiting = () => { if (current() && following) player.pause() }
    audio.onended = () => {
      if (!current()) return
      const { keepReading, page, total, onAdvance } = latest.current
      if (!keepReading || !onAdvance || page >= total) {
        player.finish()
        return stop()
      }
      player.endPage()
      release()
      setStatus('loading')
      setTimings(null)
      continuationRef.current = { storyId, page: page + 1, voice }
      onAdvance(page + 1)
    }
    audio.onerror = () => { if (current()) fail(playbackError()) }
    play(audio, playback)
  }, [audioFactory, fail, followTimings, narrationSource, play, player, playSounds, prepareSounds, release, stop, storyId])
  beginRef.current = begin

  const start = useCallback((selectedVoice = voiceId) => {
    if (narrationSource.needsVoice) {
      if (!selectedVoice) return
      try { storage.setItem('sb.voice', selectedVoice) } catch {}
      setVoiceId(selectedVoice)
    }
    stop()
    // All of this has to happen within the tap.
    const prepare = soundsRef.current && Boolean(narrationSource.loadSounds) && player.unlock()
    let primed
    if (prepare) {
      primed = audioFactory()
      primed.src = SILENCE
      Promise.resolve(primed.play()).catch(() => {})
      audioRef.current = primed
    }
    return begin(selectedVoice, page, primed, prepare)
  }, [audioFactory, begin, narrationSource, page, player, stop, storage, voiceId])

  // Takes effect at once, also in the middle of a page.
  const setSounds = useCallback((next) => {
    try { storage.setItem(narrationSource.soundsKey, String(next)) } catch {}
    soundsRef.current = next
    setSoundsState(next)
    if (!next) {
      prepareRef.current?.abort()
      player.stop()
      return
    }
    const reading = requestRef.current
    if (!reading || !narrationSource.loadSounds || !player.unlock()) return
    // Switched on while the voice is paused: they wait with it.
    if (pageRef.current?.audio.paused) player.pause()
    prepareSounds(reading.signal).then((set) => {
      if (reading.signal.aborted || !soundsRef.current || !set) return
      playSounds(set)
      const audio = pageRef.current?.audio
      if (audio && !audio.paused) player.speak()
    })
  }, [narrationSource, player, playSounds, prepareSounds, storage])

  const forgetSounds = useCallback(() => { cacheRef.current.delete(storyId) }, [storyId])

  const setKeepReading = useCallback((next) => {
    try { storage.setItem('sb.keepReading', String(next)) } catch {}
    setKeepReadingState(next)
  }, [storage])

  const setBackground = useCallback((next) => {
    try { storage.setItem(narrationSource.backgroundKey, next) } catch {}
    setBackgroundState(next)
  }, [narrationSource, storage])

  const pause = useCallback(() => {
    if (!audioRef.current) return
    audioRef.current.pause()
    player.pause()
    setStatus('paused')
  }, [player])

  const resume = useCallback(() => {
    if (!audioRef.current) return
    setStatus('playing')
    player.resume()
    play(audioRef.current, playbackRef.current)
  }, [play, player])

  // Read on demand, so that the page does not re-render as the audio advances.
  const getTime = useCallback(() => audioRef.current?.currentTime ?? 0, [])

  // Any page or story change ends reading, except the turn Keep reading made.
  useEffect(() => {
    const next = continuationRef.current
    continuationRef.current = null
    if (next && next.page === page && next.storyId === storyId) beginRef.current(next.voice, page, audioRef.current)
    else stop()
  }, [page, storyId, stop])

  useEffect(() => () => {
    cancel(false)
    player.close()
  }, [cancel, player])

  useWakeLock(keepReading && (status === 'playing' || status === 'loading'))

  return { voices, voicesStatus, voiceId, status, error, timings, keepReading, setKeepReading, sounds, setSounds, background, setBackground, preparing, forgetSounds, getTime, loadVoices, start, pause, resume, stop }
}
