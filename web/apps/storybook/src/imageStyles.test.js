// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IMAGE_STYLES as SERVER_STYLES } from '../../../../server/domain/imageStyles.js'
import { IMAGE_STYLES, SURPRISE, readStyleChoice, resolveStyle, saveStyleChoice } from './imageStyles.js'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('picture styles', () => {
  it('offers exactly the styles the server can draw, each with its own art', () => {
    expect(IMAGE_STYLES.map((style) => style.id)).toEqual(Object.keys(SERVER_STYLES))
    for (const style of IMAGE_STYLES) {
      expect(style.thumb).toContain(`${style.id}-thumb`)
      expect(style.sample).toContain(`${style.id}.webp`)
    }
  })

  it('starts on Surprise me and remembers a known choice', () => {
    expect(readStyleChoice()).toBe(SURPRISE)
    saveStyleChoice('pixel')
    expect(localStorage.getItem('sb.style')).toBe('pixel')
    expect(readStyleChoice()).toBe('pixel')
    localStorage.setItem('sb.style', 'oil')
    expect(readStyleChoice()).toBe(SURPRISE)
  })

  it('survives unavailable storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(readStyleChoice()).toBe(SURPRISE)
    expect(() => saveStyleChoice('ink')).not.toThrow()
  })

  it('turns Surprise me into a real style and leaves a chosen one alone', () => {
    expect(resolveStyle(SURPRISE, () => 0)).toBe('watercolor')
    expect(resolveStyle(SURPRISE, () => 0.999)).toBe('pastel')
    expect(resolveStyle('clay', () => 0)).toBe('clay')
  })
})
