// Where the player gets a page's audio and word timings. `open` resolves to
// {url, timings}.

// The owner's stories: narrated as they are listened to, in a chosen voice.
export const liveNarration = (api, storyId) => ({
  needsVoice: true,
  open: async (page, voiceId, { signal }) => {
    const url = await api.narrationUrl(storyId, page, voiceId, { signal })
    return { url, timings: (options) => api.narrationTimings(url, options) }
  }
})

// A shared story: the recordings its owner made.
export const recordedNarration = (api, shareId) => ({
  needsVoice: false,
  open: async (page) => ({
    url: api.sharedAudioUrl(shareId, page),
    timings: (options) => api.sharedTimings(shareId, page, options)
  })
})
