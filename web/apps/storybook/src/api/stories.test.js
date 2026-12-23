import { describe, expect, it, vi } from 'vitest'
import { createStoriesApi } from './stories.js'

describe('Story Book API', () => {
  it('keeps story prompts in POST bodies and asks for narration by story page', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ pages: [{ reply: 'Hi.', narration: '[sighs] Hi.' }] }) })
      .mockResolvedValueOnce({ ok: true, text: () => Promise.resolve('ok') })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ url: '/storybook/narration/opaque-token' }) })
    const api = createStoriesApi({ apiClient: { request, getJson: vi.fn() }, apiBaseUrl: 'https://api.example.test' })
    const pages = await api.writeStory('cats & dogs?')
    await api.drawPage('before / ', 'now & then?')
    const { signal } = new AbortController()
    const narrationUrl = await api.narrationUrl('story id', 2, 'voice-id', { signal })
    expect(pages).toEqual([{ reply: 'Hi.', narration: '[sighs] Hi.' }])
    expect(request.mock.calls[0]).toEqual(['/chat/gpt/story', { method: 'POST', body: { idea: 'cats & dogs?', format: 'narrated' }, signal: undefined }])
    expect(request.mock.calls[1]).toEqual(['/chat/gpt/image', { method: 'POST', body: { prompt: 'before / now & then?' }, signal: undefined }])
    expect(request.mock.calls[2]).toEqual(['/storybook/story%20id/narration-tokens', { method: 'POST', body: { voiceId: 'voice-id', page: 2 }, signal }])
    expect(narrationUrl).toBe('https://api.example.test/storybook/narration/opaque-token')
    expect(JSON.stringify(request.mock.calls)).not.toContain('?prompt=')
  })

  it('reads word timings from beside the audio URL', async () => {
    const getJson = vi.fn().mockResolvedValue({ words: [], starts: [], done: false })
    const api = createStoriesApi({ apiClient: { getJson }, apiBaseUrl: 'https://api.example.test' })
    const { signal } = new AbortController()
    await api.narrationTimings('https://api.example.test/storybook/narration/opaque', { signal })
    expect(getJson).toHaveBeenCalledWith('https://api.example.test/storybook/narration/opaque/timings', { signal })
  })

  it('uses an empty previous-page prompt for the first illustration', async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve('image') })
    const api = createStoriesApi({ apiClient: { request }, apiBaseUrl: '' })
    await api.drawPage('', 'Page one')
    expect(request.mock.calls[0][0]).toBe('/chat/gpt/image')
    expect(request.mock.calls[0][1].body.prompt).toBe('Page one')
  })
})
