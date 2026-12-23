import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from './Icon.jsx'
import { NarratedText } from '../NarratedText.jsx'
import { cleanStoryText } from '../text.js'

// Arrow keys and swipes. Put the returned handlers on the reading surface.
export const usePageTurning = ({ page, turn, disabled = false }) => {
  useEffect(() => {
    const keys = (event) => {
      if (event.target.closest?.('input,textarea,select,button') || disabled) return
      if (event.key === 'ArrowRight') turn(page + 1)
      if (event.key === 'ArrowLeft') turn(page - 1)
    }
    document.addEventListener('keydown', keys)
    return () => document.removeEventListener('keydown', keys)
  }, [disabled, page, turn])

  const swipe = useRef(null)
  const onPointerDown = useCallback((event) => {
    if (event.pointerType !== 'mouse' && !disabled) swipe.current = [event.clientX, event.clientY]
  }, [disabled])
  const onPointerUp = (event) => {
    if (!swipe.current) return
    const dx = event.clientX - swipe.current[0]
    const dy = event.clientY - swipe.current[1]
    swipe.current = null
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) turn(dx < 0 ? page + 1 : page - 1)
  }
  return { onPointerDown, onPointerUp }
}

const Plate = ({ image, number, title }) => {
  // Lets the frame take the picture's own shape: portrait, or square in older stories.
  const [ratio, setRatio] = useState(null)
  return image
    ? <div className='sb-plate'><img src={`data:image/jpeg;base64,${image}`} alt='' style={ratio ? { '--sb-ratio': ratio } : undefined} onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => { if (naturalHeight) setRatio(naturalWidth / naturalHeight) }} /></div>
    : <div className='sb-plate sb-plate--type'><strong>{number}</strong><em>{title}</em><span>No picture for this page — it couldn’t be drawn when the story was made.</span></div>
}

// The open book with its turn controls, on a desktop and on a phone. `pages` are
// {text, image}; `byline` heads page one and `ending` closes the last.
export const ReadingSpread = ({ storyKey, title, byline, pages, page, direction, onTurn, narration, ending, pageBarExtra }) => {
  const total = pages.length
  const { text, image } = pages[page - 1]
  return (
    <>
      <main className={`sb-reader-stage turning-${direction}`}>
        <button className='sb-turn' disabled={page === 1} aria-label='Previous page' onClick={() => onTurn(page - 1)}><Icon name='left' /></button>
        <div className='sb-book'>
          <div className='sb-spread'>
            <section className='sb-pageleaf sb-pageleaf--verso'>
              <div className='sb-running'>{title}</div>
              <Plate key={`${storyKey}/${page}`} image={image} number={page} title={title} />
              <div className='sb-folio'>{page}</div>
            </section>
            <div className='sb-gutter' />
            <section className='sb-pageleaf sb-pageleaf--recto'>
              <div className='sb-running'>{page > 1 ? title : ''}</div>
              <div className='sb-storytext'>
                {page === 1 && <><h1>{title}</h1><p className='sb-byline'>{byline}</p></>}
                <NarratedText key={`${storyKey}/${page}`} text={cleanStoryText(text)} status={narration.status} timings={narration.timings} getTime={narration.getTime} />
                {page === total && <div className='sb-end'><em>The end.</em>{ending}</div>}
              </div>
              <div className='sb-folio'>{page} / {total}</div>
            </section>
          </div>
          <nav className='sb-page-rule' aria-label='Pages'>
            {pages.map((item, index) => <button key={index} aria-current={index + 1 === page ? 'page' : undefined} aria-label={`Page ${index + 1}`} onClick={() => onTurn(index + 1)} />)}
            <span>Page {page} of {total}</span>
          </nav>
        </div>
        <button className='sb-turn' disabled={page === total} aria-label='Next page' onClick={() => onTurn(page + 1)}><Icon name='right' /></button>
      </main>
      <nav className='sb-pagebar' aria-label='Page controls'>
        <button disabled={page === 1} aria-label='Previous page' onClick={() => onTurn(page - 1)}><Icon name='left' /></button>
        <span>{page} / {total}</span>
        <button disabled={page === total} aria-label='Next page' onClick={() => onTurn(page + 1)}><Icon name='right' /></button>
        {pageBarExtra}
      </nav>
    </>
  )
}
