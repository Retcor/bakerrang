// Plays a story's backgrounds and timed effects beside the voice, on Web Audio.

// Loudness in dB relative to the voice, which averages about -20 dBFS.
const VOICE_DB = -20
const EFFECT_DB = { soft: -14, normal: -10, loud: -5 }
const BACKGROUND_UNDER_VOICE_DB = -30
const BACKGROUND_ALONE_DB = -25
// The listener's "Low" setting.
const LOW_DB = -6
// A background's level is set by its chirps and ticks, not the quiet between.
const BACKGROUND_PERCENTILE = 0.95
// How far a sudden splash or chirp may stand out from that level.
const SUDDEN_DB = 3
// Softens the highs, which are what catch the ear.
const SHELF_HZ = 2000
const SHELF_DB = -10

const PEAK_MAX = 0.9
const WINDOW_SECONDS = 0.05
const EDGE_SECONDS = 0.06
const CROSSFADE_SECONDS = 1
const FADE_IN_SECONDS = 1.2
const LEVEL_SMOOTHING_SECONDS = 0.35
const FADE_OUT_SECONDS = 1.5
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

const windowSize = (buffer) => Math.max(1, Math.round(buffer.sampleRate * WINDOW_SECONDS))

const windowPowers = (buffer) => {
  const data = buffer.getChannelData(0)
  const size = windowSize(buffer)
  const powers = []
  for (let from = 0; from < data.length; from += size) {
    const window = data.subarray(from, from + size)
    powers.push(window.reduce((sum, value) => sum + value * value, 0) / window.length)
  }
  return powers
}

const backgroundPower = (powers) => [...powers].sort((left, right) => left - right)[Math.ceil(powers.length * BACKGROUND_PERCENTILE) - 1]

// The RMS of what can be heard: windows within 20 dB of the loudest. A
// background's is that of one of its louder windows.
const measure = (buffer, isBackground) => {
  const powers = windowPowers(buffer)
  const floor = powers.reduce((most, power) => Math.max(most, power), 0) / 100
  const heard = isBackground ? [backgroundPower(powers)] : powers.filter((power) => power > 0 && power >= floor)
  let peak = 0
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    for (const value of buffer.getChannelData(channel)) peak = Math.max(peak, Math.abs(value))
  }
  return { rms: Math.sqrt(heard.reduce((sum, power) => sum + power, 0) / (heard.length || 1)), peak }
}

// The gain that puts a measured sound `db` below the voice, without clipping.
const gainFor = ({ rms, peak }, db) => rms ? Math.min(10 ** ((VOICE_DB + db) / 20) / rms, PEAK_MAX / peak) : 0

// The same sound with its highs turned down. Done before measuring, so that a
// bright sound is not also made quieter than the rest.
const soften = (buffer) => {
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext
  const offline = new Offline(buffer.numberOfChannels, buffer.length, buffer.sampleRate)
  const source = offline.createBufferSource()
  const filter = offline.createBiquadFilter()
  source.buffer = buffer
  filter.type = 'highshelf'
  filter.frequency.value = SHELF_HZ
  filter.gain.value = SHELF_DB
  source.connect(filter)
  filter.connect(offline.destination)
  source.start()
  return offline.startRendering()
}

// Turns down, in place, only the moments that jump out of a background.
const settle = (buffer) => {
  const size = windowSize(buffer)
  const powers = windowPowers(buffer)
  const most = backgroundPower(powers) * 10 ** (SUDDEN_DB / 10)
  const gains = powers.map((power) => power > most ? Math.sqrt(most / power) : 1)
  // Its neighbors go down too, so the change is over before the sound begins.
  const held = gains.map((gain, index) => Math.min(gain, gains[index - 1] ?? 1, gains[index + 1] ?? 1))
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel)
    for (let index = 0; index < data.length; index += 1) {
      const position = Math.max(0, index / size - 0.5)
      const before = Math.floor(position)
      const from = held[before]
      data[index] *= from + ((held[before + 1] ?? from) - from) * (position - before)
    }
  }
  return buffer
}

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
  // {source, gain} for the background, and the same plus `when` for effects.
  let background = null
  // The background last faded out, which may still be sounding.
  let leaving = null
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

  const backgroundLevel = () => speaking ? background.speaking : background.alone

  const stopBackground = (seconds) => {
    if (background) {
      silence(background, seconds)
      leaving = background
    }
    background = null
  }

  // Carries on if it is already playing, else crossfades to it.
  const startBackground = (sound, scale) => {
    if (background?.sound === sound) return
    stopBackground(FADE_OUT_SECONDS)
    if (!sound) return
    background = { ...play(sound.buffer), sound, speaking: sound.speaking * scale, alone: sound.alone * scale }
    background.source.loop = true
    const now = context.currentTime
    background.gain.gain.setValueAtTime(0, now)
    background.gain.gain.linearRampToValueAtTime(backgroundLevel(), now + FADE_IN_SECONDS)
    background.source.start()
  }

  const setSpeaking = (next) => {
    if (speaking === next) return
    speaking = next
    if (!background) return
    const now = context.currentTime
    background.gain.gain.cancelScheduledValues(now)
    background.gain.gain.setValueAtTime(background.gain.gain.value, now)
    background.gain.gain.setTargetAtTime(backgroundLevel(), now, LEVEL_SMOOTHING_SECONDS)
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
    // Frozen mid-fade, it would be heard again at the next reading.
    if (paused && leaving) silence(leaving, 0)
    stopBackground(STOP_FADE_SECONDS)
    leaving = null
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

    // Decodes {backgrounds, effects} from base64. Null without Web Audio.
    async load (sounds) {
      if (!context || !sounds) return null
      const decode = async ({ audio }, isBackground) => {
        try {
          const decoded = await context.decodeAudioData(Uint8Array.from(atob(audio), (character) => character.charCodeAt(0)).buffer)
          const buffer = isBackground ? settle(await soften(decoded)) : decoded
          return { buffer, loudness: measure(buffer, isBackground) }
        } catch {
          return null
        }
      }
      const [loops, decoded] = await Promise.all([
        Promise.all(sounds.backgrounds.map((item) => decode(item, true))),
        Promise.all(sounds.effects.map((item) => decode(item, false)))
      ])
      return {
        backgrounds: sounds.backgrounds.flatMap(({ pages }, index) => {
          const sound = loops[index]
          if (!sound?.loudness.rms) return []
          return [{
            pages,
            buffer: seamless(context, sound.buffer),
            speaking: gainFor(sound.loudness, BACKGROUND_UNDER_VOICE_DB),
            alone: gainFor(sound.loudness, BACKGROUND_ALONE_DB)
          }]
        }),
        effects: sounds.effects.flatMap(({ page, word, strength }, index) => {
          const sound = decoded[index]
          const level = sound ? gainFor(sound.loudness, EFFECT_DB[strength] ?? EFFECT_DB.normal) : 0
          return level ? [{ page, word, buffer: sound.buffer, level }] : []
        })
      }
    },

    // Starts this page's background, and books its effects as `audio` reaches
    // their words. `getStarts` returns the word timings known so far, and
    // `volume` is the background setting: 'off', 'low' or 'normal'.
    startPage (set, page, audio, getStarts, volume = 'normal') {
      if (!context || !set) return
      clearInterval(interval)
      const sound = volume === 'off' ? undefined : set.backgrounds.find((item) => item.pages.includes(page))
      startBackground(sound, volume === 'low' ? 10 ** (LOW_DB / 20) : 1)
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
      for (const effect of effects) silence(effect, effect.when > context.currentTime ? 0 : FADE_OUT_SECONDS)
      effects = new Set()
      stopBackground(FADE_OUT_SECONDS)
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
