// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSoundPlayer } from './soundPlayer.js'

const RATE = 1000

const audioBuffer = (samples) => ({
  numberOfChannels: 1,
  sampleRate: RATE,
  length: samples.length,
  duration: samples.length / RATE,
  getChannelData: () => samples
})

const param = () => {
  const value = { value: 0, events: [] }
  for (const name of ['setValueAtTime', 'linearRampToValueAtTime', 'setTargetAtTime']) {
    value[name] = vi.fn((...args) => value.events.push([name, ...args]))
  }
  value.cancelScheduledValues = vi.fn()
  return value
}

// Each "sound" is decoded into the samples given under its name.
const fakeContext = (decoded) => {
  const context = {
    currentTime: 10,
    destination: {},
    sources: [],
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (channels, length) => audioBuffer(new Float32Array(length)),
    createBufferSource: () => {
      const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn((gain) => { source.gain = gain }) }
      context.sources.push(source)
      return source
    },
    createGain: () => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() }),
    decodeAudioData: async (bytes) => {
      const samples = decoded[new TextDecoder().decode(bytes)]
      if (!samples) throw new Error('undecodable')
      return audioBuffer(samples)
    }
  }
  return context
}

const flat = (amplitude, length) => new Float32Array(length).fill(amplitude)
const gainAt = (db, rms) => 10 ** ((-20 + db) / 20) / rms

const decoded = {
  wind: flat(0.1, 3000),
  waves: flat(0.2, 3000),
  // Quiet but for a chirp in one window in ten.
  crickets: Float32Array.from({ length: 3000 }, (_, index) => index % 500 < 50 ? 0.3 : 0.001),
  // Steady but for one splash.
  splash: Float32Array.from({ length: 3000 }, (_, index) => index >= 1525 && index < 1575 ? 0.8 : 0.05),
  boom: flat(0.5, 500),
  // Half of it is silence, which must not count towards its loudness.
  gappy: Float32Array.from({ length: 1000 }, (_, index) => index < 500 ? 0.2 : 0),
  spiky: Float32Array.from({ length: 1000 }, (_, index) => index ? 0.045 : 1),
  silent: flat(0, 100)
}
const effect = (name, word, strength = 'normal', page = 1) => ({ page, word, strength, audio: btoa(name) })
const background = (name, pages = [1, 2]) => ({ pages, audio: btoa(name) })
const sounds = (effects, backgrounds = [background('wind')]) => ({ backgrounds, effects })

// Stands in for the offline pass that softens a background, which comes out
// `scale` as loud.
const softened = { scale: 1, filters: [] }
class FakeOffline {
  createBufferSource () {
    this.source = { connect: vi.fn(), start: vi.fn() }
    return this.source
  }

  createBiquadFilter () {
    const filter = { frequency: param(), gain: param(), connect: vi.fn() }
    softened.filters.push(filter)
    return filter
  }

  async startRendering () {
    return audioBuffer(this.source.buffer.getChannelData(0).map((value) => value * softened.scale))
  }
}

let context
let player
const setup = async (input) => {
  context = fakeContext(decoded)
  player = createSoundPlayer({ contextFactory: () => context })
  expect(player.unlock()).toBe(true)
  return player.load(input)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('OfflineAudioContext', FakeOffline)
  Object.assign(softened, { scale: 1, filters: [] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete navigator.audioSession
})

describe('sound player', () => {
  it('does nothing where there is no Web Audio', async () => {
    const quiet = createSoundPlayer()
    expect(quiet.unlock()).toBe(false)
    expect(await quiet.load(sounds([]))).toBeNull()
    for (const call of ['speak', 'pause', 'resume', 'endPage', 'finish', 'stop', 'close']) quiet[call]()
    quiet.startPage(null, 1, {}, () => null)
  })

  it('unlocks in the tap, and plays beside a silenced iPhone', async () => {
    navigator.audioSession = { type: 'auto' }
    await setup(sounds([]))
    expect(context.resume).toHaveBeenCalled()
    expect(navigator.audioSession.type).toBe('playback')
  })

  it('levels each sound against the voice, by what can be heard, without clipping', async () => {
    const set = await setup(sounds([
      effect('boom', 0, 'soft'), effect('boom', 1), effect('boom', 2, 'loud'), effect('gappy', 3), effect('spiky', 4, 'loud'), effect('silent', 5), effect('missing', 6)
    ]))
    expect(set.effects.map((item) => item.word)).toEqual([0, 1, 2, 3, 4])
    const [soft, normal, loud, gappy, spiky] = set.effects.map((item) => item.level)
    expect(soft).toBeCloseTo(gainAt(-14, 0.5))
    expect(normal).toBeCloseTo(gainAt(-10, 0.5))
    expect(loud).toBeCloseTo(gainAt(-5, 0.5))
    expect(gappy).toBeCloseTo(gainAt(-10, 0.2))
    expect(spiky).toBeCloseTo(0.9)
    expect(set.backgrounds[0].speaking).toBeCloseTo(gainAt(-30, 0.1))
    expect(set.backgrounds[0].alone).toBeCloseTo(gainAt(-25, 0.1))
  })

  it('levels a background by its chirps, not the quiet between, and drops unusable ones', async () => {
    const set = await setup(sounds([], [background('missing', [1]), background('silent', [2]), background('crickets', [3])]))
    expect(set.backgrounds.map((item) => item.pages)).toEqual([[3]])
    expect(set.backgrounds[0].alone).toBeCloseTo(gainAt(-25, 0.3))
  })

  it('turns down a sudden splash in a background, and only that', async () => {
    const set = await setup(sounds([], [background('splash')]))
    const loop = set.backgrounds[0].buffer.getChannelData(0)
    expect(set.backgrounds[0].alone).toBeCloseTo(gainAt(-25, 0.05))
    expect(Math.max(...loop)).toBeLessThan(0.1)
    expect(loop[1200]).toBeCloseTo(0.05)
    expect(loop[1700]).toBeCloseTo(0.05)
  })

  it('makes a loop with the padding trimmed and the end faded over the start', async () => {
    const ramp = Float32Array.from({ length: 3000 }, (_, index) => index / 3000)
    decoded.ramp = ramp
    const set = await setup(sounds([], [background('ramp')]))
    const loop = set.backgrounds[0].buffer.getChannelData(0)
    expect(loop).toHaveLength(3000 - 120 - 1000)
    // It starts where it left off: the sample after the last one.
    expect(loop[0]).toBeCloseTo(ramp[60 + loop.length], 2)
    expect(loop[loop.length - 1]).toBeCloseTo(ramp[60 + loop.length - 1])
    expect(loop[1000]).toBeCloseTo(ramp[1060])
    player.startPage(set, 1, {}, () => null)
    expect(context.sources[0].loop).toBe(true)
  })

  it('fades the background in, lowers it under the voice and keeps it across pages', async () => {
    const set = await setup(sounds([]))
    player.startPage(set, 1, {}, () => null)
    const [source] = context.sources
    const { events } = source.gain.gain
    const [wind] = set.backgrounds
    expect(events).toEqual([['setValueAtTime', 0, 10], ['linearRampToValueAtTime', wind.alone, 11.2]])
    player.speak()
    expect(events.at(-1)).toEqual(['setTargetAtTime', wind.speaking, 10, 0.35])
    player.endPage()
    expect(events.at(-1)).toEqual(['setTargetAtTime', wind.alone, 10, 0.35])
    player.startPage(set, 2, {}, () => null)
    expect(context.sources).toHaveLength(1)
    expect(source.stop).not.toHaveBeenCalled()

    player.finish()
    expect(source.stop).toHaveBeenCalledWith(11.5)
  })

  it('crossfades between places and fades out on a quiet page', async () => {
    const set = await setup(sounds([], [background('wind', [1, 2]), background('waves', [3])]))
    for (const page of [1, 2, 3]) player.startPage(set, page, {}, () => null)
    const [wind, waves] = context.sources
    expect(context.sources).toHaveLength(2)
    expect(wind.stop).toHaveBeenCalledWith(11.5)
    expect(waves.gain.gain.events.at(-1)).toEqual(['linearRampToValueAtTime', set.backgrounds[1].alone, 11.2])
    player.startPage(set, 4, {}, () => null)
    expect(waves.stop).toHaveBeenCalledWith(11.5)
    expect(context.sources).toHaveLength(2)
  })

  it('cuts a background caught mid-fade by a pause', async () => {
    const set = await setup(sounds([]))
    player.startPage(set, 1, {}, () => null)
    player.startPage(set, 3, {}, () => null)
    player.pause()
    player.stop()
    expect(context.sources[0].stop).toHaveBeenLastCalledWith()
  })

  it('softens the highs of backgrounds only, before setting their level', async () => {
    softened.scale = 0.5
    const set = await setup(sounds([effect('boom', 0)]))
    expect(softened.filters.map(({ type, frequency, gain }) => [type, frequency.value, gain.value])).toEqual([['highshelf', 2000, -10]])
    expect(set.backgrounds[0].alone).toBeCloseTo(gainAt(-25, 0.05))
    expect(set.effects[0].level).toBeCloseTo(gainAt(-10, 0.5))
  })

  it('plays the background quieter on Low and not at all on Off, keeping effects', async () => {
    const set = await setup(sounds([effect('boom', 0)]))
    player.startPage(set, 1, { currentTime: 0 }, () => [0], 'low')
    expect(context.sources[0].gain.gain.events.at(-1)[1]).toBeCloseTo(set.backgrounds[0].alone * 10 ** (-6 / 20))
    player.stop()
    context.sources.length = 0
    player.startPage(set, 1, { currentTime: 0 }, () => [0], 'off')
    expect(context.sources).toHaveLength(1)
    expect(context.sources[0].loop).toBeUndefined()
  })

  it('books an effect just ahead of its word, once, and skips one that is long past', async () => {
    const set = await setup(sounds([effect('boom', 0), effect('boom', 1), effect('boom', 2), effect('boom', 0, 'normal', 2)], []))
    const audio = { currentTime: 1 }
    let starts = null
    player.startPage(set, 1, audio, () => starts)
    expect(context.sources).toHaveLength(0)

    starts = [0.5, 0.8, 3]
    vi.advanceTimersByTime(200)
    // The first is 0.5 s late, the second 0.2 s, the third not due yet.
    expect(context.sources).toHaveLength(1)
    expect(context.sources[0].start).toHaveBeenCalledWith(10)
    audio.currentTime = 2
    vi.advanceTimersByTime(600)
    expect(context.sources).toHaveLength(2)
    expect(context.sources[1].start).toHaveBeenCalledWith(11)
    const [, tail, end] = context.sources[1].gain.gain.events
    expect(tail).toEqual(['setValueAtTime', set.effects[2].level, 11.25])
    expect(end).toEqual(['linearRampToValueAtTime', 0, 11.5])
  })

  const twoBooked = async () => {
    const set = await setup(sounds([effect('boom', 0), effect('boom', 1)]))
    player.startPage(set, 1, { currentTime: 0 }, () => [0, 1])
    const [loop, sounding, booked] = context.sources
    return { loop, sounding, booked }
  }

  it('freezes and carries on with the context', async () => {
    await twoBooked()
    player.pause()
    expect(context.suspend).toHaveBeenCalled()
    context.resume.mockClear()
    player.unlock()
    expect(context.resume).not.toHaveBeenCalled()
    player.resume()
    expect(context.resume).toHaveBeenCalled()
  })

  it('cancels everything on stop, at once when frozen', async () => {
    const first = await twoBooked()
    player.stop()
    for (const source of Object.values(first)) expect(source.stop).toHaveBeenCalledWith(10.2)

    const second = await twoBooked()
    player.pause()
    player.stop()
    for (const source of Object.values(second)) {
      expect(source.stop).toHaveBeenCalledWith()
      expect(source.gain.disconnect).toHaveBeenCalled()
    }
  })

  it('lets a sounding effect finish when reading turns the page, dropping the rest', async () => {
    const { loop, sounding, booked } = await twoBooked()
    player.endPage()
    expect(booked.stop).toHaveBeenCalled()
    expect(sounding.stop).not.toHaveBeenCalled()
    expect(loop.stop).not.toHaveBeenCalled()
  })

  it('closes its context', async () => {
    await setup(sounds([]))
    player.close()
    expect(context.close).toHaveBeenCalled()
  })
})
