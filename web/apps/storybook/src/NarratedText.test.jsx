// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NarratedText } from './NarratedText.jsx'

let time
const getTime = () => time
const timings = { words: ['Hush,', 'said', 'the', 'fox.'], starts: [0.5, 1, 1.5, 2] }
const text = 'Hush, said  the\nfox.'

beforeEach(() => {
  time = 0
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const view = (props = {}) => {
  const element = (next) => <NarratedText text={text} status='playing' timings={timings} getTime={getTime} {...props} {...next} />
  const result = render(element())
  const lit = () => [...result.container.querySelectorAll('.is-lit')].map((word) => word.textContent)
  const at = (seconds) => {
    time = seconds
    act(() => { vi.advanceTimersByTime(50) })
    return lit()
  }
  return { ...result, lit, at, update: (next) => result.rerender(element(next)) }
}

describe('narrated text', () => {
  it('wraps each word and leaves the text unchanged', () => {
    const { container } = view()
    expect(container.querySelector('p').textContent).toBe(text)
    expect([...container.querySelectorAll('span')].map((word) => word.textContent)).toEqual(timings.words)
    expect(container.querySelector('[aria-live],[aria-current]')).toBeNull()
  })

  it('advances with the audio and holds a word until the next one starts', () => {
    const { at } = view()
    expect(at(0.2)).toEqual([])
    expect(at(0.5)).toEqual(['Hush,'])
    expect(at(0.99)).toEqual(['Hush,'])
    expect(at(1.6)).toEqual(['the'])
    expect(at(60)).toEqual(['fox.'])
    expect(at(1.1)).toEqual(['said'])
  })

  it('holds the word while paused and lights nothing when idle or loading', () => {
    const { at, lit, update } = view()
    expect(at(1.1)).toEqual(['said'])
    update({ status: 'paused' })
    expect(at(2.5)).toEqual(['said'])
    update({ status: 'idle', timings: null })
    expect(lit()).toEqual([])
    update({ status: 'loading' })
    expect(at(1.1)).toEqual([])
  })

  it('lights the paused word when timings only arrive after pausing', () => {
    time = 1.6
    const { lit, update } = view({ status: 'paused', timings: null })
    expect(lit()).toEqual([])
    update({ status: 'paused', timings })
    expect(lit()).toEqual(['the'])
  })

  it('lets go of the newest word when timings stop partway through the page', () => {
    const { at, update } = view({ timings: { words: ['Hush,', 'said'], starts: [0.5, 1] } })
    expect(at(2.9)).toEqual(['said'])
    expect(at(3.1)).toEqual([])
    update({ timings })
    expect(at(3.2)).toEqual(['fox.'])
  })

  it('never lights a word at or after a disagreement', () => {
    const { at } = view({ timings: { words: ['Hush,', 'says', 'the', 'fox.'], starts: timings.starts } })
    expect(at(0.6)).toEqual(['Hush,'])
    expect(at(1.1)).toEqual([])
    expect(at(1.6)).toEqual([])
    expect(at(2.1)).toEqual([])
  })
})
