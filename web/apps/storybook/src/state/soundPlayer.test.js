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
  boom: flat(0.5, 500),
  // Half of it is silence, which must not count towards its loudness.
  gappy: Float32Array.from({ length: 1000 }, (_, index) => index < 500 ? 0.2 : 0),
  spiky: Float32Array.from({ length: 1000 }, (_, index) => index ? 0.045 : 1),
  silent: flat(0, 100)
}
const effect = (name, word, strength = 'normal', page = 1) => ({ page, word, strength, audio: btoa(name) })
const sounds = (effects, ambience = 'wind') => ({ ambience: btoa(ambience), effects })

let context
let player
const setup = async (input) => {
  context = fakeContext(decoded)
  player = createSoundPlayer({ contextFactory: () => context })
  expect(player.unlock()).toBe(true)
  return player.load(input)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); delete navigator.audioSession })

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
    expect(set.ambience.speaking).toBeCloseTo(gainAt(-24, 0.1))
    expect(set.ambience.alone).toBeCloseTo(gainAt(-18, 0.1))
  })

  it('makes a loop with the padding trimmed and the end faded over the start', async () => {
    const ramp = Float32Array.from({ length: 3000 }, (_, index) => index / 3000)
    decoded.ramp = ramp
    const { ambience } = await setup(sounds([], 'ramp'))
    const loop = ambience.buffer.getChannelData(0)
    expect(loop).toHaveLength(3000 - 120 - 1000)
    // It starts where it left off: the sample after the last one.
    expect(loop[0]).toBeCloseTo(ramp[60 + loop.length], 2)
    expect(loop[loop.length - 1]).toBeCloseTo(ramp[60 + loop.length - 1])
    expect(loop[1000]).toBeCloseTo(ramp[1060])
    player.startPage({ ambience, effects: [] }, 1, {}, () => null)
    expect(context.sources[0].loop).toBe(true)
  })

  it('fades the background in, lowers it under the voice and keeps it across pages', async () => {
    const set = await setup(sounds([]))
    player.startPage(set, 1, {}, () => null)
    const [source] = context.sources
    const { events } = source.gain.gain
    expect(events).toEqual([['setValueAtTime', 0, 10], ['linearRampToValueAtTime', set.ambience.alone, 11.2]])
    player.speak()
    expect(events.at(-1)).toEqual(['setTargetAtTime', set.ambience.speaking, 10, 0.35])
    player.endPage()
    expect(events.at(-1)).toEqual(['setTargetAtTime', set.ambience.alone, 10, 0.35])
    player.startPage(set, 2, {}, () => null)
    expect(context.sources).toHaveLength(1)
    expect(source.stop).not.toHaveBeenCalled()

    player.finish()
    expect(source.stop).toHaveBeenCalledWith(11.5)
  })

  it('books an effect just ahead of its word, once, and skips one that is long past', async () => {
    const set = await setup(sounds([effect('boom', 0), effect('boom', 1), effect('boom', 2), effect('boom', 0, 'normal', 2)], 'missing'))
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
    const [ambience, sounding, booked] = context.sources
    return { ambience, sounding, booked }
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
    const { ambience, sounding, booked } = await twoBooked()
    player.endPage()
    expect(booked.stop).toHaveBeenCalled()
    expect(sounding.stop).not.toHaveBeenCalled()
    expect(ambience.stop).not.toHaveBeenCalled()
  })

  it('closes its context', async () => {
    await setup(sounds([]))
    player.close()
    expect(context.close).toHaveBeenCalled()
  })
})
