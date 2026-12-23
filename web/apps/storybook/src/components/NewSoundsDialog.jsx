import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@bakerrang/web-ui'

// Replaces a story's sounds. `make({signal})` does the work; closing cancels it.
export const NewSoundsDialog = ({ title, make, onMade, onClose }) => {
  const [state, setState] = useState('confirm')
  const controllerRef = useRef(null)
  const closeRef = useRef(null)

  useEffect(() => {
    const opener = document.activeElement
    return () => {
      controllerRef.current?.abort()
      opener?.focus?.()
    }
  }, [])
  // The button pressed goes away, so focus moves to the one that is always there.
  useEffect(() => { closeRef.current?.focus() }, [state])
  useEffect(() => {
    const close = (event) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [onClose])

  const start = async () => {
    const controller = new AbortController()
    controllerRef.current = controller
    setState('working')
    try {
      await make({ signal: controller.signal })
    } catch {
      if (!controller.signal.aborted) setState('failed')
      return
    }
    if (controller.signal.aborted) return
    onMade()
    setState('done')
  }

  const messages = {
    confirm: 'This replaces the story’s background and effects. It takes about 10 seconds.',
    working: 'Making new sounds…',
    done: 'New sounds are ready. Press Read aloud to hear them.',
    failed: 'New sounds couldn’t be made. The old ones are still there. Try again.'
  }

  return (
    <div className='sb-scrim' onPointerDown={onClose}>
      <div className='sb-dialog' role='dialog' aria-modal='true' aria-labelledby='sounds-title' onPointerDown={(event) => event.stopPropagation()}>
        <h2 id='sounds-title'>New sounds for <q>{title}</q>?</h2>
        <p role={state === 'failed' ? 'alert' : 'status'}>{messages[state]}</p>
        <div className='sb-dialog__actions'>
          <Button ref={closeRef} variant='ghost' onClick={onClose}>{state === 'done' ? 'Close' : 'Cancel'}</Button>
          {(state === 'confirm' || state === 'failed') && <Button variant='gold' onClick={start}>Make new sounds</Button>}
        </div>
      </div>
    </div>
  )
}
