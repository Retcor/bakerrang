// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compressImage, useStoryGeneration } from './useStoryGeneration.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const characters = [{ name: 'Fox', look: 'A small red fox.' }]
const written = (overrides = {}) => ({
  title: 'The Moon Fox',
  characters,
  pages: [{ reply: 'Page one.', narration: '[whispers] Page one.', scene: 'Fox plants a seed.' }, { reply: 'Page two.', narration: 'Page two.' }],
  ...overrides
})

const setup = (overrides = {}) => {
  const api = {
    writeStory: vi.fn().mockResolvedValue(written()),
    drawPage: vi.fn().mockResolvedValue('raw-picture'),
    saveStory: vi.fn().mockResolvedValue({}),
    ...overrides
  }
  const onSaved = vi.fn()
  const imageProcessor = vi.fn().mockImplementation(async (value, width) => `${value}-${width}`)
  const hook = renderHook(() => useStoryGeneration({
    api,
    onSaved,
    imageProcessor,
    randomUUID: () => 'story-id',
    now: () => '2026-09-22T00:00:00.000Z'
  }))
  return { ...hook, api, onSaved, imageProcessor }
}

describe('story generation', () => {
  it('tracks real work, draws every page in parallel, and auto-saves compressed images', async () => {
    const { result, api, onSaved } = setup()
    await act(() => result.current.start('a moon garden', 'comic'))
    await waitFor(() => expect(result.current.state.phase).toBe('saved'))
    expect(api.drawPage).toHaveBeenNthCalledWith(1, 'Fox plants a seed.', { style: 'comic', characters }, expect.any(Object))
    expect(api.drawPage).toHaveBeenNthCalledWith(2, 'Page two.', { style: 'comic', characters }, expect.any(Object))
    expect(result.current.state.style).toBe('comic')
    expect(api.saveStory).toHaveBeenCalledWith({
      id: 'story-id',
      title: 'The Moon Fox',
      prompt: 'a moon garden',
      createdAt: '2026-09-22T00:00:00.000Z',
      thumbnail: 'raw-picture-200',
      style: 'comic',
      characters,
      pages: [{ reply: 'Page one.', narration: '[whispers] Page one.', scene: 'Fox plants a seed.', image: 'raw-picture-560' }, { reply: 'Page two.', narration: 'Page two.', image: 'raw-picture-560' }]
    })
    expect(onSaved).toHaveBeenCalledOnce()
  })

  it('keeps picture failures as null and preserves the save retry path', async () => {
    const { result, api, imageProcessor } = setup({
      drawPage: vi.fn().mockRejectedValueOnce(new Error('draw failed')).mockResolvedValueOnce('raw-picture'),
      saveStory: vi.fn().mockRejectedValueOnce(new Error('save failed')).mockResolvedValueOnce({})
    })
    imageProcessor.mockRejectedValueOnce(new Error('conversion failed')).mockImplementation(async (value, width) => `${value}-${width}`)
    await act(() => result.current.start('a storm', 'ink'))
    await waitFor(() => expect(result.current.state.phase).toBe('saveFailed'))
    expect(result.current.state.story.pages[0].image).toBeNull()
    await act(() => result.current.retrySave())
    await waitFor(() => expect(result.current.state.phase).toBe('saved'))
    expect(api.saveStory).toHaveBeenCalledTimes(2)
  })

  it('takes the title from the idea when the story has none', async () => {
    const { result, api } = setup({ writeStory: vi.fn().mockResolvedValue(written({ title: '' })) })
    await act(() => result.current.start('a moon garden', 'ink'))
    expect(api.saveStory).toHaveBeenCalledWith(expect.objectContaining({ title: 'A moon garden' }))
  })

  it.each([
    [200_000, [560, 560]],
    [500_000, [400, 400]]
  ])('keeps pictures of %i characters at widths %j', async (size, widths) => {
    const { result, api, imageProcessor } = setup()
    imageProcessor.mockImplementation(async (value, width) => width === 560 ? 'x'.repeat(size) : `small-${width}`)
    await act(() => result.current.start('a moon garden', 'ink'))
    const [story] = api.saveStory.mock.calls[0]
    expect(story.pages.map((page) => page.image.length > 100 ? 560 : Number(page.image.split('-')[1]))).toEqual(widths)
    expect(story.thumbnail).toBe('small-200')
  })

  it.each([['/9j/4AAQ', 'jpeg'], ['iVBORw0KGgo', 'png']])('reads %s data as %s and scales to 560 wide', async (data, type) => {
    let source
    vi.stubGlobal('Image', class {
      width = 1024
      height = 1376
      get src () { return source }
      set src (value) { source = value; this.onload() }
    })
    let canvas
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () { canvas = this; return { drawImage: () => {} } })
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,small')
    expect(await compressImage(data)).toBe('small')
    expect(source).toBe(`data:image/${type};base64,${data}`)
    expect([canvas.width, canvas.height]).toEqual([560, 753])
  })

  it('shows a writing failure without attempting a save', async () => {
    const { result, api } = setup({ writeStory: vi.fn().mockRejectedValue(new Error('offline')) })
    await act(() => result.current.start('an idea'))
    await waitFor(() => expect(result.current.state.phase).toBe('writeFailed'))
    expect(api.saveStory).not.toHaveBeenCalled()
  })
})
