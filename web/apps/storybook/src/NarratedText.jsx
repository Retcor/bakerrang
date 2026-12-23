import React, { useEffect, useMemo, useState } from 'react'

// The last word that has started by `time`, or -1.
const startedBy = (starts, time) => {
  let low = 0
  let high = starts.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (starts[middle] <= time) low = middle + 1
    else high = middle
  }
  return low - 1
}

// How long the newest timed word may stay lit when nothing is known after it.
const UNCONFIRMED_SECONDS = 2

// One page of story text, lighting the word being read aloud.
export const NarratedText = ({ text, status, timings, getTime }) => {
  // Words are at even positions and the original whitespace between them at odd ones.
  const parts = useMemo(() => text.split(/(\s+)/), [text])
  // How many timed words agree with the page from the start. Past a
  // disagreement the positions cannot be trusted, so nothing is lit.
  const matched = useMemo(() => {
    const words = timings?.words || []
    let count = 0
    while (count < words.length && words[count] === parts[count * 2]) count += 1
    return count
  }, [parts, timings])
  const [current, setCurrent] = useState(-1)
  const reading = status === 'playing' || status === 'paused'

  useEffect(() => {
    if (!reading || !timings) {
      setCurrent(-1)
      return
    }
    let frame
    let last
    const update = () => {
      const time = getTime()
      const index = startedBy(timings.starts, time)
      // If timings stop arriving mid-page, the voice has moved on without them.
      const stale = index === timings.starts.length - 1 && index * 2 < parts.length - 1 &&
        time > timings.starts[index] + UNCONFIRMED_SECONDS
      const next = index < matched && !stale ? index : -1
      if (next !== last) {
        last = next
        setCurrent(next)
      }
      if (status === 'playing') frame = window.requestAnimationFrame(update)
    }
    update()
    return () => window.cancelAnimationFrame(frame)
  }, [getTime, matched, parts, reading, status, timings])

  const lit = reading ? current : -1
  return (
    <p>{parts.map((part, position) => position % 2
      ? part
      : <span key={position} className={position === lit * 2 ? 'sb-word is-lit' : 'sb-word'}>{part}</span>)}
    </p>
  )
}
