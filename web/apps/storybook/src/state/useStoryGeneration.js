import { useCallback, useEffect, useRef, useState } from 'react'
import { deriveTitle } from '../text.js'

const PAGE_WIDTH = 560
const SMALL_PAGE_WIDTH = 400
// A story is one Firestore document, capped at 1 MiB; this leaves headroom.
const STORY_BYTES_MAX = 900 * 1000

const byteLength = (story) => new TextEncoder().encode(JSON.stringify(story)).length

export const compressImage = (base64, maxWidth = PAGE_WIDTH, quality = 0.82) => new Promise((resolve, reject) => {
  const image = new window.Image()
  image.onload = () => {
    try {
      const ratio = image.height / image.width
      const canvas = document.createElement('canvas')
      canvas.width = maxWidth
      canvas.height = Math.round(maxWidth * ratio)
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/jpeg', quality).split(',')[1])
    } catch (error) {
      reject(error)
    }
  }
  image.onerror = () => reject(new Error('Picture could not be prepared'))
  // '/9j/' is how base64 JPEG data begins.
  image.src = `data:image/${base64.startsWith('/9j/') ? 'jpeg' : 'png'};base64,${base64}`
})

const initialState = { phase: 'idle', idea: '', style: '', total: 0, done: [], pages: [], story: null, error: null }
const guardedPhases = new Set(['writing', 'drawing', 'saving', 'saveFailed'])

export const useStoryGeneration = ({ api, onSaved, imageProcessor = compressImage, randomUUID = () => crypto.randomUUID(), now = () => new Date().toISOString(), windowObject = window, documentObject = document }) => {
  const [state, setState] = useState(initialState)
  const abortRef = useRef(null)

  const persist = useCallback(async (story) => {
    setState((current) => ({ ...current, phase: 'saving', story, error: null }))
    try {
      await api.saveStory(story)
      setState((current) => ({ ...current, phase: 'saved', story }))
      onSaved(story)
    } catch (error) {
      setState((current) => ({ ...current, phase: 'saveFailed', story, error }))
    }
  }, [api, onSaved])

  const start = useCallback(async (rawIdea, style) => {
    const idea = String(rawIdea || '').trim()
    if (!idea) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setState({ ...initialState, phase: 'writing', idea, style })
    try {
      const written = await api.writeStory(idea, { signal: controller.signal })
      const { characters } = written
      const drafts = written.pages.filter((page) => page?.reply?.trim())
      const replies = drafts.map((page) => page.reply)
      if (!replies.length) throw new Error('The story came back empty')
      setState((current) => ({ ...current, phase: 'drawing', total: replies.length, done: Array(replies.length).fill(false), pages: replies.map((reply) => ({ reply, image: null })) }))

      const pictures = await Promise.all(replies.map(async (reply, index) => {
        try {
          const image = await api.drawPage(drafts[index].scene || reply, { style, characters }, { signal: controller.signal })
          return image || null
        } catch (error) {
          if (controller.signal.aborted) throw error
          return null
        } finally {
          if (!controller.signal.aborted) setState((current) => ({ ...current, done: current.done.map((done, doneIndex) => doneIndex === index ? true : done) }))
        }
      }))
      if (controller.signal.aborted) return

      const resize = async (picture, width, quality) => {
        if (!picture) return null
        try { return await imageProcessor(picture, width, quality) } catch { return null }
      }
      const pages = await Promise.all(replies.map(async (reply, index) => {
        const { narration, scene } = drafts[index]
        return { reply, narration, ...(scene ? { scene } : {}), image: await resize(pictures[index], PAGE_WIDTH, 0.82) }
      }))
      const thumbnail = await resize(pictures[0], 200, 0.75)
      const story = { id: randomUUID(), title: written.title || deriveTitle(idea), prompt: idea, createdAt: now(), thumbnail, style, characters, pages }
      if (byteLength(story) > STORY_BYTES_MAX) {
        story.pages = await Promise.all(pages.map(async (page, index) => ({
          ...page,
          image: await resize(pictures[index], SMALL_PAGE_WIDTH, 0.82) ?? page.image
        })))
      }
      await persist(story)
    } catch (error) {
      if (controller.signal.aborted) return
      setState((current) => ({ ...current, phase: 'writeFailed', error }))
    }
  }, [api, imageProcessor, now, persist, randomUUID])

  const retrySave = useCallback(() => {
    if (state.story) persist(state.story)
  }, [persist, state.story])

  const reset = useCallback(() => {
    abortRef.current?.abort()
    setState(initialState)
  }, [])

  const guarded = guardedPhases.has(state.phase)
  useEffect(() => {
    if (!guarded) return undefined
    const beforeUnload = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const protectLinks = (event) => {
      const anchor = event.target.closest?.('a[href]')
      if (!anchor || windowObject.confirm('Leave before this story is safely in your library?')) return
      event.preventDefault()
      event.stopPropagation()
    }
    windowObject.addEventListener('beforeunload', beforeUnload)
    documentObject.addEventListener('click', protectLinks, true)
    return () => {
      windowObject.removeEventListener('beforeunload', beforeUnload)
      documentObject.removeEventListener('click', protectLinks, true)
    }
  }, [documentObject, guarded, windowObject])

  useEffect(() => () => abortRef.current?.abort(), [])

  return { state, start, retrySave, reset, guarded }
}
