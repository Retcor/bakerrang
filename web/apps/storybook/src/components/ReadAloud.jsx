import React, { useCallback, useId, useRef, useState } from 'react'
import { resolveDestinations } from '@bakerrang/web-app-shell'
import { useDismiss } from '@bakerrang/web-ui'
import { Icon } from './Icon.jsx'
import { Switch } from './Switch.jsx'

const destinations = resolveDestinations(import.meta.env)

export const KeepReadingSwitch = ({ narration }) => {
  const help = useId()
  return (
    <div className='sb-keep'>
      <Switch label='Keep reading' aria-describedby={help} checked={Boolean(narration.keepReading)} onChange={(next) => narration.setKeepReading(next)} />
      <small id={help}>Turns the page and reads on.</small>
    </div>
  )
}

// `shared` is for a visitor, who only plays what the owner made.
export const SoundsSwitch = ({ narration, shared = false }) => {
  const help = useId()
  return (
    <div className='sb-keep'>
      <Switch label='Sound effects' aria-describedby={help} checked={Boolean(narration.sounds)} onChange={(next) => narration.setSounds(next)} />
      <small id={help}>{shared ? 'Plays background and timed sounds.' : 'Adds background and timed sounds. The first time takes a moment.'}</small>
    </div>
  )
}

const BACKGROUNDS = [['off', 'Off'], ['low', 'Low'], ['normal', 'Normal']]

// The Reader has two of these menus, so each needs its own radio name.
const BackgroundChoice = ({ narration }) => {
  const name = useId()
  const label = useId()
  return (
    <div className='sb-background' role='radiogroup' aria-labelledby={label}>
      <span id={label}>Background</span>
      <div>
        {BACKGROUNDS.map(([value, text]) => (
          <label key={value}>
            <input type='radio' name={name} value={value} checked={(narration.background || 'normal') === value} onChange={() => narration.setBackground(value)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </div>
  )
}

// Pressing it offers the reader's cloned voices. `plain` is for a story recorded
// beforehand, which simply plays.
export const ReadAloud = ({ narration, plain = false }) => {
  const [open, setOpen] = useState(false)
  const dismiss = useCallback(() => setOpen(false), [])
  const ref = useDismiss({ open, onDismiss: dismiss })
  const mainRef = useRef(null)
  const { status } = narration
  const idle = status === 'idle'
  const menu = idle && !plain

  // The main button stays the same element in every state, so keyboard focus
  // survives; anything that removes itself hands focus back to it.
  const press = () => {
    if (status === 'loading') return narration.stop()
    if (status === 'playing') return narration.pause()
    if (status === 'paused') return narration.resume()
    if (plain) return narration.start()
    setOpen(!open)
    if (!open) narration.loadVoices()
  }
  const choose = (voiceId) => {
    setOpen(false)
    mainRef.current?.focus()
    narration.start(voiceId)
  }
  const stop = () => {
    mainRef.current?.focus()
    narration.stop()
  }
  const labels = {
    idle: <><Icon name='speaker' /><span>Read aloud</span></>,
    loading: <><i className='sb-spinner' aria-hidden='true' />{narration.preparing ? 'Preparing sounds…' : 'Starting…'}<span className='sb-sr'> cancel</span></>,
    playing: <><Icon name='pause' />Pause</>,
    paused: <><Icon name='play' />Resume</>
  }

  return (
    <div className={`sb-menu sb-aloud-menu ${menu && open ? 'is-open' : ''}`} ref={ref}>
      <button ref={mainRef} className={`sb-aloud ${idle ? '' : 'is-playing'}`} aria-haspopup={menu ? 'true' : undefined} aria-expanded={menu ? open : undefined} onClick={press}>{labels[status]}</button>
      {status === 'paused' && <button className='sb-aloud' aria-label='Stop reading' title='Stop reading' onClick={stop}><Icon name='stop' /></button>}
      {menu && (
        <div className='sb-popover sb-voices'>
          <div role='menu' aria-label='Voices'>
            <h3>Read this page aloud</h3>
            {narration.voicesStatus === 'loading' && <p>Loading your voices…</p>}
            {narration.voicesStatus === 'error' && <p role='alert'>Your voices didn’t load. Check your connection and try again.</p>}
            {narration.voicesStatus === 'ready' && narration.voices?.length === 0 && <><p>Read aloud uses a voice you’ve cloned. You haven’t added one yet.</p><a href={destinations.account.url}>Set up a voice in Account</a></>}
            {narration.voices?.map((voice) => <button key={voice.id} role='menuitemradio' aria-checked={narration.voiceId === voice.id} onClick={() => choose(voice.id)}><i className={narration.voiceId === voice.id ? 'is-selected' : ''} />{voice.name}{voice.isPrimary && <small>Primary</small>}</button>)}
            {narration.error && <p className='is-danger' role='alert'>Couldn’t read this page aloud. Pick a voice to try again.</p>}
          </div>
          <div className='sb-popover__rule' />
          <KeepReadingSwitch narration={narration} />
          <SoundsSwitch narration={narration} />
          {narration.sounds && <BackgroundChoice narration={narration} />}
        </div>
      )}
    </div>
  )
}
