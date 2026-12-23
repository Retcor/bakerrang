// Plays a story's background and timed effects beside the voice, on Web Audio.

// Loudness in dB relative to the voice, which averages about -20 dBFS. The
// levels were approved by ear.
const VOICE_DB = -20
const EFFECT_DB = { soft: -14, normal: -10, loud: -5 }
const AMBIENCE_UNDER_VOICE_DB = -24
const AMBIENCE_ALONE_DB = -18

const PEAK_MAX = 0.9
const WINDOW_SECONDS = 0.05
const EDGE_SECONDS = 0.06
const CROSSFADE_SECONDS = 1
const FADE_IN_SECONDS = 1.2
const LEVEL_SMOOTHING_SECONDS = 0.35
const END_FADE_SECONDS = 1.5
const STOP_FADE_SECONDS = 0.2
const TAIL_SECONDS = 0.25
// Background tabs run intervals only once a second, so effects are booked ahead.
const TICK_MS = 200
const AHEAD_SECONDS = 1.2
const LATE_SECONDS = 0.3

const defaultContext = () => {
  const Context = window.AudioContext || window.webkitAudioContext
  return Context ? new Context() : null
}

// The RMS of what can be heard: windows within 20 dB of the loudest.
const measure = (buffer) => {
  const data = buffer.getChannelData(0)
  const size = Math.max(1, Math.round(buffer.sampleRate * WINDOW_SECONDS))
  const powers = []
  for (let from = 0; from < data.length; from += size) {
    const window = data.subarray(from, from + size)
    powers.push(window.reduce((sum, value) => sum + value * value, 0) / window.length)
  }
  const floor = powers.reduce((most, power) => Math.max(most, power), 0) / 100
  const heard = powers.filter((power) => power > 0 && power >= floor)
  let peak = 0
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    for (const value of buffer.getChannelData(channel)) peak = Math.max(peak, Math.abs(value))
  }
  return { rms: Math.sqrt(heard.reduce((sum, power) => sum + power, 0) / (heard.length || 1)), peak }
}

// The gain that puts a measured sound `db` below the voice, without clipping.
const gainFor = ({ rms, peak }, db) => rms ? Math.min(10 ** ((VOICE_DB + db) / 20) / rms, PEAK_MAX / peak) : 0

// MP3 pads both ends with silence: trim them, then fade the end over the start
// so that the loop has no gap.
const seamless = (context, buffer) => {
  const skip = Math.round(buffer.sampleRate * EDGE_SECONDS)
  const length = buffer.length - 2 * skip
  if (length < 2) return buffer
  const fade = Math.min(Math.round(buffer.sampleRate * CROSSFADE_SECONDS), Math.floor(length / 2))
  const loop = context.createBuffer(buffer.numberOfChannels, length - fade, buffer.sampleRate)
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel).subarray(skip, skip + length)
    const out = loop.getChannelData(channel)
    out.set(data.subarray(0, length - fade))
    for (let index = 0; index < fade; index += 1) {
      const angle = (index + 0.5) / fade * Math.PI / 2
      out[index] = data[index] * Math.sin(angle) + data[length - fade + index] * Math.cos(angle)
    }
  }
  return loop
}

export const createSoundPlayer = ({ contextFactory = defaultContext } = {}) => {
  let context = null
  let paused = false
  let speaking = false
  // {source, gain, buffer} for the background, and the same plus `when` for effects.
  let ambience = null
  let effects = new Set()
  let interval

  const play = (buffer) => {
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = buffer
    source.connect(gain)
    gain.connect(context.destination)
    return { source, gain }
  }

  // A suspended clock would hold a fade until the next reading, so cut instead.
  const silence = ({ source, gain }, seconds) => {
    const now = context.currentTime
    if (paused || !seconds) {
      source.stop()
      gain.disconnect()
      return
    }
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(gain.gain.value, now)
    gain.gain.linearRampToValueAtTime(0, now + seconds)
    source.stop(now + seconds)
  }

  const ambienceLevel = () => speaking ? ambience.speaking : ambience.alone

  const stopAmbience = (seconds) => {
    if (ambience) silence(ambience, seconds)
    ambience = null
  }

  const startAmbience = (sound) => {
    if (ambience?.sound === sound) return
    stopAmbience(STOP_FADE_SECONDS)
    if (!sound) return
    ambience = { ...play(sound.buffer), sound, speaking: sound.speaking, alone: sound.alone }
    ambience.source.loop = true
    const now = context.currentTime
    ambience.gain.gain.setValueAtTime(0, now)
    ambience.gain.gain.linearRampToValueAtTime(ambienceLevel(), now + FADE_IN_SECONDS)
    ambience.source.start()
  }

  const setSpeaking = (next) => {
    if (speaking === next) return
    speaking = next
    if (!ambience) return
    const now = context.currentTime
    ambience.gain.gain.cancelScheduledValues(now)
    ambience.gain.gain.setValueAtTime(ambience.gain.gain.value, now)
    ambience.gain.gain.setTargetAtTime(ambienceLevel(), now, LEVEL_SMOOTHING_SECONDS)
  }

  const schedule = ({ buffer, level }, delay) => {
    const effect = { ...play(buffer), when: context.currentTime + delay }
    const end = effect.when + buffer.duration
    effect.gain.gain.setValueAtTime(level, effect.when)
    effect.gain.gain.setValueAtTime(level, Math.max(effect.when, end - TAIL_SECONDS))
    effect.gain.gain.linearRampToValueAtTime(0, end)
    effect.source.onended = () => effects.delete(effect)
    effects.add(effect)
    effect.source.start(effect.when)
  }

  const endEffects = (seconds) => {
    clearInterval(interval)
    for (const effect of effects) silence(effect, seconds)
    effects = new Set()
  }

  const stop = () => {
    endEffects(STOP_FADE_SECONDS)
    stopAmbience(STOP_FADE_SECONDS)
    paused = false
    speaking = false
  }

  return {
    // Call within a tap. False where there is no Web Audio.
    unlock () {
      context ||= contextFactory()
      if (!context) return false
      // Without this an iPhone's silent switch mutes these sounds but not the voice.
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback'
      } catch {}
      Promise.resolve(paused ? context.suspend() : context.resume()).catch(() => {})
      return true
    },

    // Decodes {ambience, effects} from base64. Null when nothing can be played.
    async load (sounds) {
      if (!context || !sounds) return null
      const decode = async (data) => {
        try {
          const buffer = await context.decodeAudioData(Uint8Array.from(atob(data), (character) => character.charCodeAt(0)).buffer)
          return { buffer, loudness: measure(buffer) }
        } catch {
          return null
        }
      }
      const [background, ...decoded] = await Promise.all([sounds.ambience, ...sounds.effects.map((effect) => effect.audio)].map(decode))
      return {
        ambience: background?.loudness.rms
          ? {
              buffer: seamless(context, background.buffer),
              speaking: gainFor(background.loudness, AMBIENCE_UNDER_VOICE_DB),
              alone: gainFor(background.loudness, AMBIENCE_ALONE_DB)
            }
          : null,
        effects: sounds.effects.flatMap(({ page, word, strength }, index) => {
          const sound = decoded[index]
          const level = sound ? gainFor(sound.loudness, EFFECT_DB[strength] ?? EFFECT_DB.normal) : 0
          return level ? [{ page, word, buffer: sound.buffer, level }] : []
        })
      }
    },

    // Starts the background, and books this page's effects as `audio` reaches
    // their words. `getStarts` returns the word timings known so far.
    startPage (set, page, audio, getStarts) {
      if (!context || !set) return
      clearInterval(interval)
      startAmbience(set.ambience)
      const waiting = new Set(set.effects.filter((effect) => effect.page === page))
      const tick = () => {
        const starts = getStarts()
        if (!starts) return
        for (const effect of waiting) {
          const at = starts[effect.word]
          if (at === undefined) continue
          const delay = at - audio.currentTime
          if (delay > AHEAD_SECONDS) continue
          waiting.delete(effect)
          if (delay >= -LATE_SECONDS) schedule(effect, Math.max(0, delay))
        }
      }
      interval = setInterval(tick, TICK_MS)
      tick()
    },

    // Whether the voice is being heard: the background makes room for it.
    speak () { setSpeaking(true) },

    // Freezes the background and the effects, sounding and booked, together.
    pause () {
      paused = true
      context?.suspend().catch(() => {})
    },

    resume () {
      paused = false
      context?.resume().catch(() => {})
    },

    // Reading goes on to another page: what is sounding finishes, the rest is dropped.
    endPage () {
      clearInterval(interval)
      for (const effect of effects) {
        if (effect.when > context.currentTime) {
          silence(effect, 0)
          effects.delete(effect)
        }
      }
      setSpeaking(false)
    },

    // Reading reached its end: fade out, letting a sounding effect play on meanwhile.
    finish () {
      clearInterval(interval)
      for (const effect of effects) silence(effect, effect.when > context.currentTime ? 0 : END_FADE_SECONDS)
      effects = new Set()
      stopAmbience(END_FADE_SECONDS)
      speaking = false
    },

    stop,

    close () {
      stop()
      context?.close?.()?.catch(() => {})
      context = null
    }
  }
}
