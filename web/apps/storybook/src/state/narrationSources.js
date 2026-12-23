// Where the player gets a page's audio and word timings. `open` resolves to
// {url, timings}. `loadSounds`, when there is one, resolves to the story's sounds
// or null, and `soundsKey` remembers the listener's choice about them.
// `backgroundKey`, where the listener has one, holds the background volume.

// The owner's stories: narrated as they are listened to, in a chosen voice.
export const liveNarration = (api, storyId) => ({
  needsVoice: true,
  soundsKey: 'sb.sounds',
  soundsDefault: false,
  backgroundKey: 'sb.background',
  // Made on first use, which takes long enough to say so.
  loadSounds: async ({ signal, onPreparing }) => {
    const sounds = await api.getSounds(storyId, { signal })
    if (sounds) return sounds
    onPreparing()
    return api.makeSounds(storyId, { signal })
  },
  open: async (page, voiceId, { signal }) => {
    const url = await api.narrationUrl(storyId, page, voiceId, { signal })
    return { url, timings: (options) => api.narrationTimings(url, options) }
  }
})

// A shared story: the recordings its owner made.
export const recordedNarration = (api, shareId, hasSounds = false) => ({
  needsVoice: false,
  soundsKey: 'sb.sharedSounds',
  soundsDefault: true,
  ...(hasSounds ? { loadSounds: ({ signal }) => api.sharedSounds(shareId, { signal }) } : {}),
  open: async (page) => ({
    url: api.sharedAudioUrl(shareId, page),
    timings: (options) => api.sharedTimings(shareId, page, options)
  })
})
