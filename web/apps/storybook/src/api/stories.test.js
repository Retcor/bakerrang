import { describe, expect, it, vi } from 'vitest'
import { createStoriesApi } from './stories.js'

describe('Story Book API', () => {
  it('keeps story prompts in POST bodies and asks for narration by story page', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ title: ' Cats ', characters: [{ name: 'Cat', look: 'Grey.' }], pages: [{ reply: 'Hi.', narration: '[sighs] Hi.', scene: 'A cat waves.' }] }) })
      .mockResolvedValueOnce({ ok: true, text: () => Promise.resolve('ok') })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ url: '/storybook/narration/opaque-token' }) })
    const api = createStoriesApi({ apiClient: { request, getJson: vi.fn() }, apiBaseUrl: 'https://api.example.test' })
    const written = await api.writeStory('cats & dogs?')
    await api.drawPage('now & then?', { style: 'comic', characters: written.characters })
    const { signal } = new AbortController()
    const narrationUrl = await api.narrationUrl('story id', 2, 'voice-id', { signal })
    expect(written).toEqual({ title: 'Cats', characters: [{ name: 'Cat', look: 'Grey.' }], pages: [{ reply: 'Hi.', narration: '[sighs] Hi.', scene: 'A cat waves.' }] })
    expect(request.mock.calls[0]).toEqual(['/chat/gpt/story', { method: 'POST', body: { idea: 'cats & dogs?', format: 'narrated' }, signal: undefined }])
    expect(request.mock.calls[1]).toEqual(['/chat/gpt/image', { method: 'POST', body: { prompt: 'now & then?', style: 'comic', characters: [{ name: 'Cat', look: 'Grey.' }] }, signal: undefined }])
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

  it('fetches, makes and shares sounds', async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ sounds: 'made' }) })
    const getJson = vi.fn().mockResolvedValue({ sounds: null })
    const api = createStoriesApi({ apiClient: { request, getJson }, apiBaseUrl: '' })
    const { signal } = new AbortController()
    expect(await api.getSounds('a b', { signal })).toBeNull()
    expect(await api.makeSounds('a b', { replace: true, signal })).toBe('made')
    await api.sharedSounds('link', { signal })
    expect(getJson.mock.calls).toEqual([['/storybook/a%20b/sounds', { signal }], ['/shared/link/sounds', { signal }]])
    expect(request).toHaveBeenCalledWith('/storybook/a%20b/sounds', { method: 'POST', body: { replace: true }, signal })
  })

  it('tolerates a story reply with no title or characters', async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ pages: [{ reply: 'Hi.' }] }) })
    const api = createStoriesApi({ apiClient: { request }, apiBaseUrl: '' })
    expect(await api.writeStory('a cat')).toEqual({ title: '', characters: [], pages: [{ reply: 'Hi.' }] })
  })
})
