// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNarration } from './useNarration.js'
import { recordedNarration } from './narrationSources.js'

beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); vi.useRealTimers() })

const player = () => {
  const value = { pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn(), play: vi.fn().mockResolvedValue(), src: '', paused: false }
  value.begin = () => value.onplaying?.()
  value.finish = () => value.onended?.()
  return value
}

const fakeSounds = () => ({
  unlock: vi.fn(() => true),
  load: vi.fn(async (sounds) => sounds && { decoded: sounds }),
  startPage: vi.fn(),
  speak: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  endPage: vi.fn(),
  finish: vi.fn(),
  stop: vi.fn(),
  close: vi.fn()
})

const SOUNDS = { backgrounds: [{ pages: [1, 2], audio: 'a' }], effects: [] }
const liveApi = (extra = {}) => ({
  narrationUrl: vi.fn(async (story, page) => `/audio/${page}`),
  narrationTimings: vi.fn().mockResolvedValue({ words: [], starts: [], done: true }),
  getSounds: vi.fn().mockResolvedValue(SOUNDS),
  makeSounds: vi.fn().mockResolvedValue(SOUNDS),
  ...extra
})

const setup = ({ api = liveApi(), source, on = true } = {}) => {
  if (on) localStorage.setItem('sb.sounds', 'true')
  const audio = player()
  const audioFactory = vi.fn(() => audio)
  const effects = fakeSounds()
  const hook = renderHook(({ page }) => useNarration({ api, source, storyId: 'a', page, total: 2, onAdvance: vi.fn(), audioFactory, storage: localStorage, soundPlayerFactory: () => effects }), { initialProps: { page: 1 } })
  return { ...hook, api, audio, audioFactory, effects }
}
const start = (hook) => act(() => hook.result.current.start('voice'))

describe('sounds while reading', () => {
  it('are off for the owner by default, changing nothing', async () => {
    const hook = setup({ on: false })
    expect(hook.result.current.sounds).toBe(false)
    await start(hook)
    expect(hook.effects.unlock).not.toHaveBeenCalled()
    expect(hook.api.getSounds).not.toHaveBeenCalled()
    expect(hook.audioFactory).toHaveBeenCalledTimes(1)
    expect(hook.audio.play).toHaveBeenCalledTimes(1)
  })

  it('unlock and prime within the tap, then start together', async () => {
    let resolve
    const api = liveApi({ getSounds: vi.fn(() => new Promise((_resolve) => { resolve = _resolve })) })
    const hook = setup({ api })
    let started
    act(() => { started = hook.result.current.start('voice') })
    expect(hook.effects.unlock).toHaveBeenCalled()
    expect(hook.audio.play).toHaveBeenCalledTimes(1)
    expect(hook.audio.src).toMatch(/^data:audio\/wav;base64,/)
    expect(hook.result.current.status).toBe('loading')
    await act(async () => {})
    expect(api.narrationUrl).toHaveBeenCalled()
    expect(hook.audio.play).toHaveBeenCalledTimes(1)
    await act(async () => { resolve(SOUNDS); await started })
    expect(hook.audio.src).toBe('/audio/1')
    expect(hook.audio.play).toHaveBeenCalledTimes(2)
    expect(hook.audioFactory).toHaveBeenCalledTimes(1)
    expect(hook.effects.startPage).toHaveBeenCalledWith({ decoded: SOUNDS }, 1, hook.audio, expect.any(Function), 'normal')
    act(() => hook.audio.begin())
    expect(hook.effects.speak).toHaveBeenCalled()
  })

  it('are made the first time, saying so, and fetched once for the story', async () => {
    let resolve
    const api = liveApi({ getSounds: vi.fn().mockResolvedValue(null), makeSounds: vi.fn(() => new Promise((_resolve) => { resolve = _resolve })) })
    const hook = setup({ api })
    let started
    act(() => { started = hook.result.current.start('voice') })
    await act(async () => {})
    expect(hook.result.current.preparing).toBe(true)
    await act(async () => { resolve(SOUNDS); await started })
    expect(hook.result.current.preparing).toBe(false)
    await start(hook)
    expect(api.makeSounds).toHaveBeenCalledTimes(1)
    act(() => hook.result.current.forgetSounds())
    act(() => { hook.result.current.start('voice') })
    await act(async () => {})
    expect(api.getSounds).toHaveBeenCalledTimes(2)
  })

  it('never stop the voice: a failure is silent', async () => {
    const hook = setup({ api: liveApi({ getSounds: vi.fn().mockRejectedValue(Object.assign(new Error('old API'), { status: 404 })) }) })
    await start(hook)
    expect(hook.api.makeSounds).not.toHaveBeenCalled()
    expect(hook.audio.src).toBe('/audio/1')
    expect(hook.result.current.error).toBeNull()
    expect(hook.effects.startPage).not.toHaveBeenCalled()
  })

  it.each([['fetching', 8000, SOUNDS], ['making', 60000, null]])('are given up on when %s takes too long', async (name, limit, existing) => {
    vi.useFakeTimers()
    const hang = vi.fn(() => new Promise(() => {}))
    const api = liveApi(existing ? { getSounds: hang } : { getSounds: vi.fn().mockResolvedValue(null), makeSounds: hang })
    const hook = setup({ api })
    act(() => { hook.result.current.start('voice') })
    await act(() => vi.advanceTimersByTimeAsync(limit - 1))
    expect(hook.audio.src).not.toBe('/audio/1')
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(hook.audio.src).toBe('/audio/1')
  })

  it.each([
    ['the button', (hook) => hook.result.current.stop()],
    ['a page turn', (hook) => hook.rerender({ page: 2 })],
    ['unmount', (hook) => hook.unmount()]
  ])('stop being prepared on %s', async (name, cancel) => {
    let signal
    const api = liveApi({ getSounds: vi.fn((id, options) => { signal = options.signal; return new Promise(() => {}) }) })
    const hook = setup({ api })
    act(() => { hook.result.current.start('voice') })
    await act(async () => { cancel(hook) })
    expect(signal.aborted).toBe(true)
    expect(hook.audio.src).toBe('')
  })

  it('pause, stall and resume with the voice', async () => {
    const hook = setup()
    await start(hook)
    act(() => hook.audio.onwaiting())
    expect(hook.effects.pause).not.toHaveBeenCalled()
    act(() => hook.audio.begin())
    act(() => hook.audio.onwaiting())
    expect(hook.effects.pause).toHaveBeenCalledTimes(1)
    act(() => hook.result.current.pause())
    act(() => hook.audio.onpause())
    expect(hook.effects.pause).toHaveBeenCalledTimes(3)
    hook.effects.resume.mockClear()
    act(() => hook.result.current.resume())
    expect(hook.effects.resume).toHaveBeenCalled()
  })

  it('carry on over a Keep reading page turn and fade at the end', async () => {
    localStorage.setItem('sb.keepReading', 'true')
    const hook = setup()
    await start(hook)
    act(() => hook.audio.begin())
    hook.effects.stop.mockClear()
    act(() => hook.audio.finish())
    await act(async () => hook.rerender({ page: 2 }))
    expect(hook.effects.endPage).toHaveBeenCalled()
    expect(hook.effects.stop).not.toHaveBeenCalled()
    expect(hook.effects.startPage).toHaveBeenLastCalledWith({ decoded: SOUNDS }, 2, hook.audio, expect.any(Function), 'normal')
    expect(hook.api.getSounds).toHaveBeenCalledTimes(1)
    act(() => hook.audio.finish())
    expect(hook.effects.finish).toHaveBeenCalled()
    hook.unmount()
    expect(hook.effects.close).toHaveBeenCalled()
  })

  const shared = (hasSounds) => {
    const api = {
      sharedAudioUrl: () => '/shared.mp3',
      sharedTimings: vi.fn().mockResolvedValue({ words: [], starts: [], done: true }),
      sharedSounds: vi.fn().mockResolvedValue(SOUNDS)
    }
    return setup({ api, source: recordedNarration(api, 'link', hasSounds), on: false })
  }

  it('keep the chosen background volume, Normal unless a known one is stored', async () => {
    const hook = setup()
    expect(hook.result.current.background).toBe('normal')
    act(() => hook.result.current.setBackground('low'))
    expect(localStorage.getItem('sb.background')).toBe('low')
    await start(hook)
    expect(hook.effects.startPage.mock.calls.at(-1)[4]).toBe('low')
    cleanup()
    expect(setup().result.current.background).toBe('low')
    cleanup()
    localStorage.setItem('sb.background', 'loud')
    expect(setup().result.current.background).toBe('normal')
  })

  it('play a visitor the normal background whatever the owner chose', async () => {
    localStorage.setItem('sb.background', 'off')
    const hook = shared(true)
    expect(hook.result.current.background).toBe('normal')
    await start(hook)
    expect(hook.effects.startPage.mock.calls.at(-1)[4]).toBe('normal')
  })

  it('are on for a visitor, unless the story has none', async () => {
    const hook = shared(true)
    expect(hook.result.current.sounds).toBe(true)
    await start(hook)
    expect(hook.api.sharedSounds).toHaveBeenCalledWith('link', { signal: expect.any(AbortSignal) })
    cleanup()
    const none = shared(false)
    await start(none)
    expect(none.api.sharedSounds).not.toHaveBeenCalled()
    expect(none.effects.unlock).not.toHaveBeenCalled()
  })

  it('can be switched off and on while reading', async () => {
    const hook = shared(true)
    await start(hook)
    act(() => hook.audio.begin())
    hook.effects.stop.mockClear()
    act(() => hook.result.current.setSounds(false))
    expect(hook.effects.stop).toHaveBeenCalled()
    expect(localStorage.getItem('sb.sharedSounds')).toBe('false')
    hook.effects.startPage.mockClear()
    hook.effects.speak.mockClear()
    await act(async () => hook.result.current.setSounds(true))
    expect(hook.effects.unlock).toHaveBeenCalledTimes(2)
    expect(hook.effects.startPage).toHaveBeenCalledTimes(1)
    expect(hook.effects.speak).toHaveBeenCalled()

    act(() => hook.result.current.setSounds(false))
    hook.audio.paused = true
    hook.effects.pause.mockClear()
    await act(async () => hook.result.current.setSounds(true))
    expect(hook.effects.pause).toHaveBeenCalled()
  })
})
