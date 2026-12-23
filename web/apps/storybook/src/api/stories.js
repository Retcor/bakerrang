import { jsonOrThrow, joinApiUrl } from '@bakerrang/web-api-client'

const textOrThrow = async (response) => {
  if (response.ok) return response.text()
  const message = await response.text().catch(() => '')
  const error = new Error(message || `Request failed with status ${response.status}`)
  error.status = response.status
  throw error
}

const sharePath = (id) => `/storybook/${encodeURIComponent(id)}/share`
const sharedPath = (shareId) => `/shared/${encodeURIComponent(shareId)}`

export const createStoriesApi = ({ apiClient, apiBaseUrl }) => ({
  listStories: () => apiClient.getJson('/storybook?view=summary'),
  getStory: (id) => apiClient.getJson(`/storybook/${encodeURIComponent(id)}`),
  saveStory: async (story) => jsonOrThrow(await apiClient.request('/storybook', { method: 'POST', body: story })),
  renameStory: async (id, title) => jsonOrThrow(await apiClient.request(`/storybook/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } })),
  deleteStory: async (id) => jsonOrThrow(await apiClient.request(`/storybook/${encodeURIComponent(id)}`, { method: 'DELETE' })),
  writeStory: async (idea, { signal } = {}) => {
    const payload = await jsonOrThrow(await apiClient.request('/chat/gpt/story', { method: 'POST', body: { idea, format: 'narrated' }, signal }))
    return {
      title: typeof payload?.title === 'string' ? payload.title.trim() : '',
      characters: Array.isArray(payload?.characters) ? payload.characters : [],
      pages: Array.isArray(payload?.pages) ? payload.pages : []
    }
  },
  drawPage: async (scene, { style, characters }, { signal } = {}) => textOrThrow(await apiClient.request('/chat/gpt/image', { method: 'POST', body: { prompt: scene, style, characters }, signal })),
  listVoices: async () => jsonOrThrow(await apiClient.request('/text/to/speech/v1/voices')),
  narrationUrl: async (storyId, page, voiceId, { signal } = {}) => {
    const payload = await jsonOrThrow(await apiClient.request(`/storybook/${encodeURIComponent(storyId)}/narration-tokens`, { method: 'POST', body: { voiceId, page }, signal }))
    return joinApiUrl(apiBaseUrl, payload.url)
  },
  narrationTimings: (audioUrl, { signal } = {}) => apiClient.getJson(`${audioUrl}/timings`, { signal }),
  getSounds: async (id, { signal } = {}) => (await apiClient.getJson(`/storybook/${encodeURIComponent(id)}/sounds`, { signal })).sounds,
  makeSounds: async (id, { replace, signal } = {}) => (await jsonOrThrow(await apiClient.request(`/storybook/${encodeURIComponent(id)}/sounds`, { method: 'POST', body: { replace }, signal }))).sounds,
  createShare: async (id) => jsonOrThrow(await apiClient.request(sharePath(id), { method: 'POST' })),
  recordSharedPage: async (id, page, voiceId, { signal } = {}) => jsonOrThrow(await apiClient.request(`${sharePath(id)}/recordings`, { method: 'POST', body: { page, voiceId }, signal })),
  setShare: async (id, changes) => jsonOrThrow(await apiClient.request(sharePath(id), { method: 'PATCH', body: changes })),
  stopSharing: async (id) => jsonOrThrow(await apiClient.request(sharePath(id), { method: 'DELETE' })),
  getSharedStory: (shareId) => apiClient.getJson(sharedPath(shareId)),
  sharedSounds: (shareId, { signal } = {}) => apiClient.getJson(`${sharedPath(shareId)}/sounds`, { signal }),
  sharedAudioUrl: (shareId, page) => joinApiUrl(apiBaseUrl, `${sharedPath(shareId)}/pages/${page}/audio`),
  sharedTimings: (shareId, page, { signal } = {}) => apiClient.getJson(`${sharedPath(shareId)}/pages/${page}/timings`, { signal })
})
