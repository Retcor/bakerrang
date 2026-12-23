// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNarration } from './useNarration.js'
import { recordedNarration } from './narrationSources.js'

const player = () => {
  const value = { pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn(), play: vi.fn().mockResolvedValue(), src: '' }
  value.begin = () => value.onplaying?.()
  value.finish = () => value.onended?.()
  return value
}

let lock
beforeEach(() => {
  localStorage.clear()
  lock = { request: vi.fn(async () => ({ released: false, release: vi.fn(async function () { this.released = true }) })) }
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: lock })
})
afterEach(() => { cleanup(); delete navigator.wakeLock })

const setup = async ({ keep = true, total = 3, page = 1 } = {}) => {
  if (keep) localStorage.setItem('sb.keepReading', 'true')
  const audio = player()
  const factory = vi.fn(() => audio)
  const api = {
    listVoices: vi.fn(),
    narrationUrl: vi.fn(async (story, number) => `/audio/${number}`),
    narrationTimings: vi.fn().mockResolvedValue({ words: ['One'], starts: [0], done: true })
  }
  const statuses = []
  const onAdvance = vi.fn()
  const hook = renderHook((props) => {
    const narration = useNarration({ api, total, onAdvance, audioFactory: factory, storage: localStorage, ...props })
    statuses.push(narration.status)
    return narration
  }, { initialProps: { storyId: 'a', page } })
  await act(() => hook.result.current.start('voice'))
  act(() => audio.begin())
  return { ...hook, audio, factory, api, onAdvance, statuses }
}
const finishAndTurn = async (hook, page) => {
  act(() => hook.audio.finish())
  await act(async () => hook.rerender({ storyId: 'a', page }))
}
const held = async (index = 0) => lock.request.mock.results[index].value

describe('keep reading', () => {
  it('is off by default, remembered, and survives blocked storage', async () => {
    const hook = await setup({ keep: false })
    expect(hook.result.current.keepReading).toBe(false)
    act(() => hook.audio.finish())
    expect(hook.onAdvance).not.toHaveBeenCalled()
    expect(hook.result.current.status).toBe('idle')
    act(() => hook.result.current.setKeepReading(true))
    expect(localStorage.getItem('sb.keepReading')).toBe('true')

    const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    const other = renderHook(() => useNarration({ api: {}, storyId: 'a', page: 1, storage: blocked }))
    expect(other.result.current.keepReading).toBe(false)
    act(() => other.result.current.setKeepReading(true))
    expect(other.result.current.keepReading).toBe(true)
  })

  it('turns the page and reads on in the same voice and the same audio element', async () => {
    const hook = await setup()
    hook.statuses.length = 0
    await finishAndTurn(hook, 2)
    expect(hook.onAdvance).toHaveBeenCalledWith(2)
    expect(hook.api.narrationUrl).toHaveBeenLastCalledWith('a', 2, 'voice', { signal: expect.any(AbortSignal) })
    expect(hook.audio.src).toBe('/audio/2')
    expect(hook.audio.play).toHaveBeenCalledTimes(2)
    expect(hook.factory).toHaveBeenCalledTimes(1)
    expect(hook.statuses).not.toContain('idle')
    expect(hook.result.current.status).toBe('loading')
    await act(async () => hook.audio.begin())
    expect(hook.result.current.status).toBe('playing')
    await finishAndTurn(hook, 3)
    expect(hook.audio.src).toBe('/audio/3')
    expect(hook.factory).toHaveBeenCalledTimes(1)
  })

  it('stops after the last page', async () => {
    const hook = await setup({ page: 3 })
    act(() => hook.audio.finish())
    expect(hook.onAdvance).not.toHaveBeenCalled()
    expect(hook.result.current.status).toBe('idle')
    expect(hook.audio.src).toBe('')
  })

  it.each([
    ['stop, as a manual turn does', async (hook) => { act(() => hook.result.current.stop()); await act(async () => hook.rerender({ storyId: 'a', page: 2 })) }],
    ['a different page', async (hook) => { await act(async () => hook.rerender({ storyId: 'a', page: 3 })) }],
    ['a different story', async (hook) => { await act(async () => hook.rerender({ storyId: 'b', page: 2 })) }]
  ])('does not carry on after %s', async (name, interrupt) => {
    const hook = await setup()
    act(() => hook.audio.finish())
    await interrupt(hook)
    expect(hook.api.narrationUrl).toHaveBeenCalledTimes(1)
    expect(hook.result.current.status).toBe('idle')
  })

  it.each([
    ['stop', (hook) => hook.result.current.stop()],
    ['a manual page change', (hook) => hook.rerender({ storyId: 'a', page: 3 })],
    ['unmount', (hook) => hook.unmount()]
  ])('ignores the next page arriving late after %s', async (name, interrupt) => {
    const hook = await setup()
    let resolve
    hook.api.narrationUrl.mockImplementationOnce(() => new Promise((_resolve) => { resolve = _resolve }))
    await finishAndTurn(hook, 2)
    act(() => { interrupt(hook) })
    await act(async () => resolve('/audio/2'))
    expect(hook.audio.play).toHaveBeenCalledTimes(1)
    expect(hook.audio.src).toBe('')
  })

  it('stops with the usual error when the next page cannot be read', async () => {
    const hook = await setup()
    hook.audio.play.mockRejectedValueOnce(new Error('not allowed'))
    await finishAndTurn(hook, 2)
    await waitFor(() => expect(hook.result.current.error?.message).toBe('not allowed'))
    expect(hook.result.current.status).toBe('idle')
  })

  it('plays a shared recording without a voice', async () => {
    const audio = player()
    const api = { sharedAudioUrl: (id, page) => `/shared/${id}/pages/${page}/audio`, sharedTimings: vi.fn().mockResolvedValue({ words: ['One'], starts: [0], done: true }) }
    const source = recordedNarration(api, 'link')
    const { result } = renderHook(() => useNarration({ source, storyId: 'link', page: 1, audioFactory: () => audio, storage: localStorage }))
    await act(() => result.current.start())
    expect(audio.src).toBe('/shared/link/pages/1/audio')
    await act(async () => audio.begin())
    expect(result.current.timings).toEqual({ words: ['One'], starts: [0] })
    expect(localStorage.getItem('sb.voice')).toBeNull()
  })
})

describe('screen wake lock', () => {
  it('is held while reading with Keep reading on, across pages, and released on pause', async () => {
    const hook = await setup()
    await waitFor(() => expect(lock.request).toHaveBeenCalledWith('screen'))
    const sentinel = await held()
    await finishAndTurn(hook, 2)
    await act(async () => hook.audio.begin())
    expect(lock.request).toHaveBeenCalledTimes(1)
    expect(sentinel.release).not.toHaveBeenCalled()
    act(() => hook.result.current.pause())
    expect(sentinel.release).toHaveBeenCalled()
  })

  it.each([
    ['stop', (hook) => hook.result.current.stop()],
    ['the end', (hook) => hook.audio.finish()],
    ['unmount', (hook) => hook.unmount()]
  ])('is released on %s', async (name, end) => {
    const hook = await setup({ page: 3 })
    const sentinel = await held()
    act(() => { end(hook) })
    expect(sentinel.release).toHaveBeenCalled()
  })

  it('is asked for again when the page becomes visible, and only then', async () => {
    await setup()
    const sentinel = await held()
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(lock.request).toHaveBeenCalledTimes(1)
    sentinel.released = true
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(lock.request).toHaveBeenCalledTimes(2)
  })

  it('is not used with Keep reading off, and its failure is ignored', async () => {
    await setup({ keep: false })
    expect(lock.request).not.toHaveBeenCalled()
    cleanup()
    lock.request.mockRejectedValue(new Error('denied'))
    const hook = await setup()
    expect(hook.result.current.status).toBe('playing')
    expect(hook.result.current.error).toBeNull()
  })
})
