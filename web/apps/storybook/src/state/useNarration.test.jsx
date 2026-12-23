// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNarration } from './useNarration.js'

afterEach(cleanup)

const audio = ({ errorOnLoad = false } = {}) => {
  const teardownError = vi.fn()
  const value = {
    pause: vi.fn(),
    removeAttribute: vi.fn(),
    play: vi.fn().mockResolvedValue(),
    src: '',
    onended: null,
    onerror: null,
    teardownError
  }
  value.load = vi.fn(() => {
    if (!errorOnLoad) return
    queueMicrotask(() => {
      teardownError()
      value.onerror?.(new Event('error'))
    })
  })
  value.begin = () => value.onplaying?.(new Event('playing'))
  value.fail = () => value.onerror?.(new Event('error'))
  value.finish = () => value.onended?.(new Event('ended'))
  return value
}

describe('narration', () => {
  it('loads cloned voices lazily and remembers the selected voice', async () => {
    const api = { listVoices: vi.fn().mockResolvedValue([{ id: 'primary', name: 'Reader', isPrimary: true }]), narrationUrl: vi.fn().mockResolvedValue('/audio') }
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() }
    const { result } = renderHook(() => useNarration({ api, storyId: 'a', page: 1, audioFactory: audio, storage }))
    expect(api.listVoices).not.toHaveBeenCalled()
    await act(() => result.current.loadVoices())
    expect(result.current.voicesStatus).toBe('ready')
    act(() => { result.current.start('primary') })
    expect(storage.setItem).toHaveBeenCalledWith('sb.voice', 'primary')
    await waitFor(() => expect(result.current.status).toBe('loading'))
  })

  it('ignores the browser error caused by intentional source teardown and can restart', async () => {
    const first = audio({ errorOnLoad: true })
    const second = audio()
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second)
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockResolvedValue('/audio') }
    const { result } = renderHook(() => useNarration({ api, storyId: 'a', page: 1, audioFactory: factory, storage: localStorage }))

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(first.play).toHaveBeenCalled())
    act(() => result.current.stop())
    await waitFor(() => expect(first.teardownError).toHaveBeenCalled())
    expect(result.current.error).toBeNull()
    expect(result.current.status).toBe('idle')

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(second.play).toHaveBeenCalled())
    act(() => second.begin())
    expect(result.current.status).toBe('playing')
  })

  it('stops without an error on page and story changes', async () => {
    const first = audio({ errorOnLoad: true })
    const second = audio({ errorOnLoad: true })
    const third = audio({ errorOnLoad: true })
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValue(third)
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockResolvedValue('/audio') }
    const { result, rerender, unmount } = renderHook(({ storyId, page }) => useNarration({ api, storyId, page, audioFactory: factory, storage: localStorage }), { initialProps: { storyId: 'a', page: 1 } })

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(first.play).toHaveBeenCalled())
    rerender({ storyId: 'a', page: 2 })
    await waitFor(() => expect(first.teardownError).toHaveBeenCalled())
    expect(result.current.error).toBeNull()

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(second.play).toHaveBeenCalled())
    rerender({ storyId: 'b', page: 2 })
    await waitFor(() => expect(second.teardownError).toHaveBeenCalled())
    expect(result.current.error).toBeNull()

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(third.play).toHaveBeenCalled())
    unmount()
    await waitFor(() => expect(third.teardownError).toHaveBeenCalled())
    expect(third.pause).toHaveBeenCalled()
    expect(third.src).toBe('')
  })

  it('ignores stale callbacks after narration is replaced', async () => {
    const first = audio()
    const second = audio()
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second)
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockResolvedValue('/audio') }
    const { result } = renderHook(() => useNarration({ api, storyId: 'a', page: 1, audioFactory: factory, storage: localStorage }))

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(first.play).toHaveBeenCalled())
    const staleError = first.onerror
    act(() => { result.current.start('voice') })
    await waitFor(() => expect(second.play).toHaveBeenCalled())
    act(() => second.begin())
    act(() => staleError(new Event('error')))

    expect(second.pause).not.toHaveBeenCalled()
    expect(result.current.status).toBe('playing')
    expect(result.current.error).toBeNull()
  })

  it('reports a genuine error from the active playback', async () => {
    const current = audio({ errorOnLoad: true })
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockResolvedValue('/audio') }
    const { result } = renderHook(() => useNarration({ api, storyId: 'a', page: 1, audioFactory: () => current, storage: localStorage }))

    act(() => { result.current.start('voice') })
    await waitFor(() => expect(current.play).toHaveBeenCalled())
    act(() => current.fail())

    await waitFor(() => expect(result.current.error?.message).toBe('Could not read this page aloud'))
    expect(result.current.status).toBe('idle')
  })

  const active = async (player = audio()) => {
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockResolvedValue('/audio') }
    const factory = vi.fn(() => player)
    const hook = renderHook(() => useNarration({ api, storyId: 'a', page: 2, audioFactory: factory, storage: localStorage }))
    await act(() => hook.result.current.start('voice'))
    return { ...hook, api, factory, player }
  }

  it('asks for one audio stream per page and pauses and resumes it in place', async () => {
    const { result, api, factory, player } = await active()
    expect(api.narrationUrl).toHaveBeenCalledWith('a', 2, 'voice', { signal: expect.any(AbortSignal) })
    expect(result.current.status).toBe('loading')
    act(() => player.begin())

    act(() => result.current.pause())
    expect(result.current.status).toBe('paused')
    expect(player.pause).toHaveBeenCalledTimes(1)
    expect(player.src).toBe('/audio')

    act(() => result.current.resume())
    expect(result.current.status).toBe('playing')
    expect(player.play).toHaveBeenCalledTimes(2)
    expect(factory).toHaveBeenCalledTimes(1)

    act(() => player.onpause(new Event('pause')))
    expect(result.current.status).toBe('paused')
    act(() => player.finish())
    expect(result.current.status).toBe('idle')
    expect(player.src).toBe('')
  })

  it('surfaces a failed resume but not a play interrupted by pause', async () => {
    const { result, player } = await active()
    act(() => player.begin())
    act(() => result.current.pause())

    player.play.mockRejectedValueOnce(Object.assign(new Error('interrupted'), { name: 'AbortError' }))
    await act(async () => result.current.resume())
    expect(result.current.error).toBeNull()

    act(() => result.current.pause())
    player.play.mockRejectedValueOnce(new Error('connection dropped'))
    await act(async () => result.current.resume())
    expect(result.current.error?.message).toBe('connection dropped')
    expect(result.current.status).toBe('idle')
  })

  it('cancels a pending token request on stop without reporting an error', async () => {
    let signal
    let reject
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn((storyId, page, voice, options) => new Promise((_resolve, _reject) => { signal = options.signal; reject = _reject })) }
    const factory = vi.fn(audio)
    const { result } = renderHook(() => useNarration({ api, storyId: 'a', page: 1, audioFactory: factory, storage: localStorage }))

    act(() => { result.current.start('voice') })
    expect(result.current.status).toBe('loading')
    await act(async () => {
      result.current.stop()
      reject(new Error('aborted'))
    })
    expect(signal.aborted).toBe(true)
    expect(result.current.status).toBe('idle')
    expect(result.current.error).toBeNull()
    expect(factory).not.toHaveBeenCalled()
  })

  describe('word timings', () => {
    afterEach(() => vi.useRealTimers())

    const following = async (narrationTimings) => {
      vi.useFakeTimers()
      const player = audio()
      const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockResolvedValue('/audio'), narrationTimings }
      const hook = renderHook(({ page }) => useNarration({ api, storyId: 'a', page, audioFactory: () => player, storage: localStorage }), { initialProps: { page: 1 } })
      await act(() => hook.result.current.start('voice'))
      return { ...hook, player }
    }
    const wait = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
    const reply = (words, done = false) => ({ words, starts: words.map((word, index) => index), done })

    it('polls once audio plays, quickly until words arrive and then slowly until done', async () => {
      const timings = vi.fn()
        .mockResolvedValueOnce(reply([]))
        .mockResolvedValueOnce(reply(['One']))
        .mockResolvedValueOnce(reply([]))
        .mockResolvedValue(reply(['One', 'two'], true))
      const { result, player } = await following(timings)
      await wait(2000)
      expect(timings).not.toHaveBeenCalled()

      await act(async () => player.begin())
      expect(timings).toHaveBeenCalledWith('/audio', { signal: expect.any(AbortSignal) })
      expect(result.current.timings).toBeNull()
      await wait(499)
      expect(timings).toHaveBeenCalledTimes(1)
      await wait(1)
      expect(result.current.timings).toEqual({ words: ['One'], starts: [0] })
      await act(async () => player.begin())
      expect(timings).toHaveBeenCalledTimes(2)
      await wait(1199)
      expect(timings).toHaveBeenCalledTimes(2)
      await wait(1)
      expect(result.current.timings.words).toEqual(['One'])
      await wait(1200)
      expect(result.current.timings.words).toEqual(['One', 'two'])
      await wait(60000)
      expect(timings).toHaveBeenCalledTimes(4)

      player.currentTime = 3.5
      expect(result.current.getTime()).toBe(3.5)
      act(() => result.current.stop())
      expect(result.current.timings).toBeNull()
      expect(result.current.getTime()).toBe(0)
    })

    it('never overlaps polls and keeps polling while paused', async () => {
      let answer
      const timings = vi.fn(() => new Promise((resolve) => { answer = resolve }))
      const { result, player } = await following(timings)
      await act(async () => player.begin())
      await wait(10000)
      expect(timings).toHaveBeenCalledTimes(1)
      act(() => result.current.pause())
      await act(async () => answer(reply(['One'])))
      await wait(1200)
      expect(timings).toHaveBeenCalledTimes(2)
      expect(result.current.status).toBe('paused')
    })

    it.each([
      ['stop', ({ result }) => result.current.stop()],
      ['a page change', ({ rerender }) => rerender({ page: 2 })],
      ['unmount', ({ unmount }) => unmount()],
      ['the end of the audio', ({ player }) => player.finish()],
      ['an audio error', ({ player }) => player.fail()]
    ])('stops polling on %s', async (name, end) => {
      let answer
      const timings = vi.fn().mockResolvedValueOnce(reply(['One'])).mockImplementation(() => new Promise((resolve) => { answer = resolve }))
      const hook = await following(timings)
      await act(async () => hook.player.begin())
      await wait(1200)
      const { signal } = timings.mock.calls[1][1]
      act(() => end(hook))
      expect(signal.aborted).toBe(true)
      await act(async () => answer(reply(['One', 'two'])))
      await wait(10000)
      expect(timings).toHaveBeenCalledTimes(2)
      expect(hook.result.current.timings?.words).not.toEqual(['One', 'two'])
    })

    it('gives up quietly after repeated failures without touching the audio', async () => {
      const timings = vi.fn().mockRejectedValue(new Error('offline'))
      const { result, player } = await following(timings)
      await act(async () => player.begin())
      await wait(60000)
      expect(timings).toHaveBeenCalledTimes(5)
      expect(result.current.status).toBe('playing')
      expect(result.current.error).toBeNull()
      expect(player.pause).not.toHaveBeenCalled()
    })
  })

  it('reports a token request failure', async () => {
    const api = { listVoices: vi.fn(), narrationUrl: vi.fn().mockRejectedValue(new Error('no token')) }
    const { result } = renderHook(() => useNarration({ api, storyId: 'a', page: 1, storage: localStorage }))
    await act(() => result.current.start('voice'))
    expect(result.current.error?.message).toBe('no token')
    expect(result.current.status).toBe('idle')
  })
})
