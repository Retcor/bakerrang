import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@bakerrang/web-ui'
import { Switch } from './Switch.jsx'

const toShare = (story) => story.shareId
  ? { shareId: story.shareId, readAloud: story.shareReadAloud === true, voiceId: story.shareVoiceId || null }
  : null

const preferredVoice = (voices, chosen) =>
  (voices.find((voice) => voice.id === chosen) || voices.find((voice) => voice.isPrimary) || voices[0])?.id || ''

export const ShareDialog = ({ storyId, title, api, accountUrl, onShareChange, onClose }) => {
  const [story, setStory] = useState(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [share, setShare] = useState(null)
  const [voices, setVoices] = useState(null)
  const [voicesFailed, setVoicesFailed] = useState(false)
  const [voiceId, setVoiceId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recording, setRecording] = useState(null)
  const [retry, setRetry] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState('')
  const controllerRef = useRef(null)
  const linkRef = useRef(null)
  const closeRef = useRef(null)
  const voiceField = useId()

  useEffect(() => {
    const opener = document.activeElement
    closeRef.current?.focus()
    // Closing while recording cancels it.
    return () => {
      controllerRef.current?.abort()
      opener?.focus?.()
    }
  }, [])

  useEffect(() => {
    const close = (event) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [onClose])

  const apply = useCallback((next) => {
    setShare(next)
    onShareChange(storyId, next)
  }, [onShareChange, storyId])

  // Asked fresh each time: the story may have been shared from another device.
  const load = useCallback(async () => {
    setLoadFailed(false)
    try {
      const loaded = await api.getStory(storyId)
      setStory(loaded)
      apply(toShare(loaded))
    } catch {
      setLoadFailed(true)
    }
  }, [api, apply, storyId])
  useEffect(() => { load() }, [load])

  const loadVoices = useCallback(async () => {
    setVoicesFailed(false)
    try {
      setVoices(await api.listVoices())
    } catch {
      setVoicesFailed(true)
    }
  }, [api])
  const shared = Boolean(share)
  useEffect(() => { if (shared) loadVoices() }, [loadVoices, shared])
  useEffect(() => { if (voices) setVoiceId((current) => current || preferredVoice(voices, share?.voiceId)) }, [share?.voiceId, voices])

  const act = async (action, message) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch {
      setError(message)
    } finally {
      setBusy(false)
    }
  }

  const createLink = () => act(async () => apply(await api.createShare(storyId)), 'The link couldn’t be created. Try again.')

  const stopSharing = () => act(async () => {
    await api.stopSharing(storyId)
    setConfirming(false)
    setRetry(false)
    setNotice('')
    apply(null)
  }, 'Sharing couldn’t be stopped. The link still works. Try again.')

  const turnOff = () => act(async () => apply(await api.setShare(storyId, { readAloud: false })), 'Read aloud couldn’t be turned off. Try again.')

  const cancelRecording = () => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setRecording(null)
  }

  // Pages already recorded in this voice are skipped by the server.
  const record = async (voice) => {
    const controller = new AbortController()
    controllerRef.current = controller
    const total = story.pages.length
    let page = 0
    setError('')
    setRetry(false)
    setRecording({ page: 1, total })
    try {
      // Off while recording, so the link never plays a mix of voices.
      if (share.readAloud) apply(await api.setShare(storyId, { readAloud: false }))
      for (page = 1; page <= total; page += 1) {
        if (controller.signal.aborted) return
        setRecording({ page, total })
        await api.recordSharedPage(storyId, page, voice, { signal: controller.signal })
      }
      if (controller.signal.aborted) return
      // Once sent this cannot be taken back, so show what happened even if cancelled.
      apply(await api.setShare(storyId, { readAloud: true, voiceId: voice }))
    } catch (nextError) {
      if (controller.signal.aborted) return
      const why = nextError.status === 413 || nextError.status === 429 ? ` ${nextError.message.replace(/\.$/, '')}.` : ''
      // Page 0: turning the old recording off failed, so nothing has changed.
      setError(page === 0
        ? 'Read aloud couldn’t be changed. Try again.'
        : page > total
          ? 'The pages are recorded, but read aloud couldn’t be turned on. Try again.'
          : `Recording stopped at page ${page}.${why} The link still works, without read aloud.`)
      setRetry(true)
    }
    if (controllerRef.current === controller) {
      controllerRef.current = null
      setRecording(null)
    }
  }

  const chooseVoice = (next) => {
    setVoiceId(next)
    setError('')
    setRetry(false)
  }

  const link = share ? `${window.location.origin}/shared/${share.shareId}` : ''
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setNotice('Link copied.')
    } catch {
      linkRef.current?.focus()
      linkRef.current?.select()
      setNotice('Couldn’t copy it for you. The link is selected, so copy it from there.')
    }
  }
  const send = () => { Promise.resolve(navigator.share({ title, url: link })).catch(() => {}) }

  const readAloud = () => {
    if (voicesFailed) return <p role='alert'>Your voices didn’t load. <button type='button' className='sb-quiet' onClick={loadVoices}>Try again</button></p>
    if (!voices) return <p>Loading your voices…</p>
    if (!voices.length) return <p>Read aloud uses a voice you’ve cloned. You haven’t added one yet. <a href={accountUrl}>Set up a voice in Account</a></p>
    return (
      <>
        <Switch label='Read aloud' checked={Boolean(recording) || share.readAloud} disabled={busy} onChange={(next) => { if (next) record(voiceId); else if (recording) cancelRecording(); else turnOff() }} />
        <p>Records the story once in this voice. Anyone with the link can hear it.</p>
        <label className='sb-share__voice' htmlFor={voiceField}>Voice
          <select id={voiceField} value={voiceId} disabled={busy || Boolean(recording)} onChange={(event) => chooseVoice(event.target.value)}>
            {voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}{voice.isPrimary ? ' (primary)' : ''}</option>)}
          </select>
        </label>
        {/* Asked for separately: each recording costs money, and arrow keys step through a select. */}
        {share.readAloud && !recording && voiceId && voiceId !== share.voiceId && <Button variant='ghost' size='small' disabled={busy} onClick={() => record(voiceId)}>Record in this voice</Button>}
        {recording && <div className='sb-share__progress'><span role='status'>Recording page {recording.page} of {recording.total}…</span><button type='button' className='sb-quiet' onClick={cancelRecording}>Cancel</button></div>}
      </>
    )
  }

  const body = () => {
    if (loadFailed) return <p role='alert'>Sharing settings didn’t load. <button type='button' className='sb-quiet' onClick={load}>Try again</button></p>
    if (!story) return <p>Checking…</p>
    if (!share) return <p>Anyone with the link can read this story without signing in. They see the title, date, words and pictures, and nothing else from your account.</p>
    return (
      <>
        <label className='sb-sr' htmlFor='sb-share-link'>Link to this story</label>
        <div className='sb-share__link'>
          <input id='sb-share-link' ref={linkRef} readOnly value={link} onFocus={(event) => event.target.select()} />
          <Button variant='ghost' size='small' onClick={copy}>Copy</Button>
          {typeof navigator.share === 'function' && <Button variant='ghost' size='small' onClick={send}>Send…</Button>}
        </div>
        <div className='sb-share__notice' role='status'>{notice}</div>
        <div className='sb-share__section'>{readAloud()}</div>
        <div className='sb-share__section'>
          {confirming
            ? <><p>The link stops working at once. Sharing again makes a new link.</p><div className='sb-dialog__actions'><Button variant='ghost' size='small' onClick={() => setConfirming(false)}>Keep sharing</Button><button type='button' className='sb-danger-button' disabled={busy} onClick={stopSharing}>Stop sharing</button></div></>
            : <button type='button' className='sb-quiet' onClick={() => { cancelRecording(); setConfirming(true) }}>Stop sharing</button>}
        </div>
      </>
    )
  }

  return (
    <div className='sb-scrim' onPointerDown={onClose}>
      <div className='sb-dialog sb-share' role='dialog' aria-modal='true' aria-labelledby='share-title' onPointerDown={(event) => event.stopPropagation()}>
        <h2 id='share-title'>Share <q>{title}</q></h2>
        {body()}
        {error && <div className='sb-share__error' role='alert'><span>{error}</span>{retry && voiceId && <Button variant='ghost' size='small' onClick={() => record(voiceId)}>Try again</Button>}</div>}
        <div className='sb-dialog__actions'>
          <Button ref={closeRef} variant='ghost' onClick={onClose}>{story && !share ? 'Cancel' : 'Close'}</Button>
          {story && !share && <Button variant='gold' disabled={busy} onClick={createLink}>Create link</Button>}
        </div>
      </div>
    </div>
  )
}
