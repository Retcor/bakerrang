/* eslint-disable react/jsx-handler-names, react/jsx-closing-tag-location, react/jsx-indent */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { AccountMenu, AppSwitcher, BrandLink, ProductEmblem, resolveDestinations } from '@bakerrang/web-app-shell'
import { AUTH_STATUS, useAuth } from '@bakerrang/web-auth'
import { Button, IconButton, useDismiss } from '@bakerrang/web-ui'
import logoUrl from './assets/bakerrang-logo.png'
import { useStories } from './state/StoriesProvider.jsx'
import { useStoryGeneration } from './state/useStoryGeneration.js'
import { useNarration } from './state/useNarration.js'
import { getReadingPosition, setReadingPosition } from './state/readingPosition.js'
import { IMAGE_STYLES, SURPRISE, findStyle, readStyleChoice, resolveStyle, saveStyleChoice } from './imageStyles.js'
import { formatDate } from './format.js'
import { Icon } from './components/Icon.jsx'
import { ReadAloud } from './components/ReadAloud.jsx'
import { ReadingSpread, usePageTurning } from './components/ReadingSpread.jsx'
import { ShareDialog } from './components/ShareDialog.jsx'
import { NewSoundsDialog } from './components/NewSoundsDialog.jsx'
import { SharedStory } from './SharedStory.jsx'

export { ReadAloud }

const destinations = resolveDestinations(import.meta.env)

const GoogleIcon = () => <svg className='sb-google' viewBox='0 0 24 24' aria-hidden='true'><path fill='currentColor' d='M23.5 12.3c0-.9-.1-1.5-.2-2.2H12v4.1h6.5c-.1 1-.8 2.6-2.3 3.6l3.6 2.8c2.1-2 3.7-4.9 3.7-8.3zM12 24c3.2 0 5.9-1.1 7.9-2.9l-3.6-2.8c-1 .7-2.3 1.2-4.3 1.2-3.3 0-6.1-2.2-7.1-5.2l-3.7 2.9C3.2 21.3 7.3 24 12 24zM4.9 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3L1.2 6.8C.4 8.3 0 10.1 0 12s.4 3.7 1.2 5.2l3.7-2.9zM12 4.8c1.8 0 3 .8 3.7 1.4l2.7-2.7C16.9 1.9 14.4.9 12 .9 7.3.9 3.2 3.6 1.2 6.8l3.7 2.9C5.9 6.7 8.7 4.8 12 4.8z' /></svg>

const AppBar = ({ signedIn = true }) => {
  const auth = useAuth()
  return (
    <header className='sb-appbar'>
      <div className='sb-appbar__inner'>
        <BrandLink logoSrc={logoUrl} launcherUrl={destinations.launcher.url} appName='Story Book' appUrl='/' />
        <div className='sb-spacer' />
        {signedIn
          ? <div className='sb-chrome'><AppSwitcher destinations={destinations} current='storybook' /><AccountMenu destinations={destinations} themeControl /></div>
          : <Button variant='ghost' size='small' onClick={auth.login}><GoogleIcon />Sign in</Button>}
      </div>
    </header>
  )
}

export const AuthBoundary = ({ children }) => {
  const auth = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    if (auth.status !== AUTH_STATUS.AUTHENTICATED || location.pathname !== '/') return
    try {
      const returnTo = sessionStorage.getItem('sb.return')
      if (returnTo && returnTo !== '/') {
        sessionStorage.removeItem('sb.return')
        navigate(returnTo, { replace: true })
      }
    } catch {}
  }, [auth.status, location.pathname, navigate])

  if (auth.status === AUTH_STATUS.LOADING) return <main className='sb-auth-loading' aria-label='Checking sign-in status' />
  if (auth.status === AUTH_STATUS.ANONYMOUS) {
    const knownRoute = location.pathname === '/' || location.pathname === '/new' || /^\/story\/[^/]+(?:\/[^/]+)?$/.test(location.pathname)
    if (!knownRoute) return <NotFound />
    if (location.pathname !== '/') {
      try { sessionStorage.setItem('sb.return', `${location.pathname}${location.search}`) } catch {}
    }
    return <Welcome />
  }
  return children
}

const Welcome = () => {
  const auth = useAuth()
  return (
    <div className='sb-page sb-page--paper'><AppBar signedIn={false} /><main className='sb-stage sb-stage--single'><div className='sb-spread sb-welcome'>
      <section className='sb-pageleaf sb-pageleaf--verso'><div className='sb-running'>An example page</div><div className='sb-welcome-art' aria-label='An open book waiting for a story'><ProductEmblem id='storybook' /></div><div className='sb-folio'>1</div></section>
      <div className='sb-gutter' />
      <section className='sb-pageleaf sb-pageleaf--recto'><div className='sb-running' /><div className='sb-storytext'><h1>Type an idea. Read the story it becomes.</h1><p>Story Book writes a short story from a single idea, draws a picture for every page, and keeps it in your private library.</p><p>Any page can be read aloud in a voice you’ve cloned in your BakerRang account.</p><Button variant='gold' onClick={auth.login}><GoogleIcon />Sign in with Google</Button></div><p className='sb-fine'>Part of BakerRang. <a href={destinations.launcher.url}>See all the tools</a></p></section>
    </div>
    </main>
    </div>
  )
}

const StoryMenu = ({ story, onShare, onRename, onDelete, onNewSounds }) => {
  const [open, setOpen] = useState(false)
  const dismiss = useCallback(() => setOpen(false), [])
  const ref = useDismiss({ open, onDismiss: dismiss })
  const triggerRef = useRef(null)
  // Focus goes to the trigger first, so the dialog can hand it back on closing.
  const openDialog = (show) => {
    setOpen(false)
    triggerRef.current?.focus()
    show()
  }
  return (
    <div className={`sb-menu ${open ? 'is-open' : ''}`} ref={ref}>
      <IconButton ref={triggerRef} className='sb-menu__trigger' aria-label={`Options for ${story.title}`} aria-expanded={open} aria-haspopup='true' onClick={() => setOpen(!open)}><Icon name='more' /></IconButton>
      <div className='sb-popover' role='menu'>
        <button role='menuitem' onClick={() => openDialog(onShare)}><Icon name='share' />Share</button>
        <button role='menuitem' onClick={() => { setOpen(false); onRename() }}><Icon name='pencil' />Rename</button>
        {onNewSounds && <button role='menuitem' onClick={() => openDialog(onNewSounds)}><Icon name='sounds' />New sounds</button>}
        <div className='sb-popover__rule' />
        <button className='is-danger' role='menuitem' onClick={() => { setOpen(false); onDelete() }}><Icon name='trash' />Delete story</button>
      </div>
    </div>
  )
}

const RenameField = ({ story, onCancel, onSave }) => {
  const [title, setTitle] = useState(story.title)
  const [saving, setSaving] = useState(false)
  const inputRef = useRef(null)
  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select() }, [])
  const submit = async (event) => {
    event.preventDefault()
    if (!title.trim()) return
    setSaving(true)
    try { await onSave(title); onCancel() } finally { setSaving(false) }
  }
  return <form className='sb-rename' onSubmit={submit}><label className='sb-sr' htmlFor={`rename-${story.id}`}>Story title</label><input ref={inputRef} id={`rename-${story.id}`} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} /><Button variant='ghost' size='small' disabled={saving || !title.trim()}>Save</Button><button type='button' className='sb-quiet' onClick={onCancel}>Cancel</button></form>
}

const ConfirmDialog = ({ story, onCancel, onConfirm }) => {
  const cancelRef = useRef(null)
  useEffect(() => {
    cancelRef.current?.focus()
    const close = (event) => { if (event.key === 'Escape') onCancel() }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [onCancel])
  return (
    <div className='sb-scrim' onPointerDown={onCancel}><div className='sb-dialog' role='alertdialog' aria-modal='true' aria-labelledby='delete-title' aria-describedby='delete-description' onPointerDown={(event) => event.stopPropagation()}>
      <h2 id='delete-title'>Delete <q>{story.title}</q>?</h2><p id='delete-description'>This removes the story and its pictures from your library. It can’t be undone.</p><div className='sb-dialog__actions'><Button ref={cancelRef} variant='ghost' onClick={onCancel}>Keep it</Button><button className='sb-danger-button' onClick={onConfirm}>Delete story</button></div>
    </div>
    </div>
  )
}

const Library = () => {
  const { api, stories, status, error, loadStories, renameStory, deleteStory, updateShare } = useStories()
  const [sharing, setSharing] = useState(null)
  const closeShare = useCallback(() => setSharing(null), [])
  const [renaming, setRenaming] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [notice, setNotice] = useState(null)
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    if (!location.state?.deleted) return
    setNotice(`Deleted “${location.state.deleted}”.`)
    navigate(location.pathname, { replace: true, state: null })
  }, [location.pathname, location.state, navigate])

  const remove = async () => {
    const title = deleting.title
    await deleteStory(deleting.id)
    setDeleting(null)
    setNotice(`Deleted “${title}”.`)
  }

  let content
  if (status === 'loading' || status === 'idle') content = <div aria-busy='true' aria-label='Loading your stories'>{Array.from({ length: 4 }, (_, index) => <div className='sb-skeleton' key={index}><i /><span><i /><i /></span></div>)}</div>
  else if (status === 'error') content = <div className='sb-empty' role='alert'><h2>Your stories didn’t load.</h2><p>{error?.message || 'Check your connection, then try again. Nothing has been lost.'}</p><Button variant='ghost' onClick={loadStories}>Try again</Button></div>
  else if (!stories.length) content = <div className='sb-empty'><ProductEmblem id='storybook' /><h2>Nothing here yet.</h2><p>Every story you write is listed here, like the contents of a book. Start with a single idea.</p><Link className='br-button br-button--gold' to='/new'><Icon name='plus' />Begin your first story</Link></div>
  else {
    content = (
      <ol className='sb-contents-list'>{stories.map((story) => {
        const position = getReadingPosition(story.id)
        return (
          <li className='sb-entry' key={story.id}>
            {renaming !== story.id && <Link className='sb-entry__link' to={`/story/${story.id}/${position || 1}`} aria-label={`${story.title}${position ? `, continue from page ${position}` : ''}`} />}
            <div className={`sb-thumb ${story.thumbnail ? '' : 'sb-thumb--type'}`}>{story.thumbnail ? <img src={`data:image/jpeg;base64,${story.thumbnail}`} alt='' width='64' height='64' loading='lazy' decoding='async' /> : story.title.slice(0, 1)}{position && <span className='sb-ribbon' aria-hidden='true' />}</div>
            <div className='sb-entry__body'>{renaming === story.id
              ? <RenameField story={story} onCancel={() => setRenaming(null)} onSave={(title) => renameStory(story.id, title)} />
              : <><div className='sb-entry__top'><span className='sb-entry__title'>{story.title}</span><span className='sb-leader' /><span className='sb-entry__meta'>{story.shared && <>Shared · </>}{position && <><b>Stopped at p. {position}</b> · </>}{story.pageCount} pp · {formatDate(story.createdAt)}</span></div><p className='sb-entry__excerpt'>{story.excerpt}</p></>}
            </div>
            {renaming !== story.id && <StoryMenu story={story} onShare={() => setSharing(story)} onRename={() => setRenaming(story.id)} onDelete={() => setDeleting(story)} />}
          </li>
        )
      })}
      </ol>
    )
  }

  return <div className='sb-page'><AppBar /><main className='sb-desk'><article className='sb-leaf' aria-labelledby='stories-title'><header className='sb-contents-head'><div><h1 id='stories-title'>Stories</h1><p>{status === 'ready' ? `${stories.length || 'No'} ${stories.length === 1 ? 'story' : 'stories'}${stories.length ? ' · newest first' : ' yet'}` : 'Loading…'}</p></div>{stories.length > 0 && <Link className='br-button br-button--gold sb-library-action' to='/new'><Icon name='plus' />Begin a new story</Link>}</header>{notice && <div className='sb-status' role='status'>{notice}<IconButton aria-label='Dismiss' onClick={() => setNotice(null)}><Icon name='close' /></IconButton></div>}{content}</article></main>{stories.length > 0 && <div className='sb-mobile-action'><Link className='br-button br-button--gold' to='/new'><Icon name='plus' />Begin a new story</Link></div>}{deleting && <ConfirmDialog story={deleting} onCancel={() => setDeleting(null)} onConfirm={remove} />}{sharing && <ShareDialog storyId={sharing.id} title={sharing.title} api={api} accountUrl={destinations.account.url} onShareChange={updateShare} onClose={closeShare} />}</div>
}

const GenerationSteps = ({ state }) => {
  const drawingDone = state.done.filter(Boolean).length
  const styleLabel = findStyle(state.style)?.label
  const styleNote = styleLabel ? ` Style: ${styleLabel}.` : ''
  const stage = (name) => {
    if (name === 'writing') return state.phase === 'writing' ? 'now' : ['drawing', 'saving', 'saved', 'saveFailed'].includes(state.phase) ? 'done' : state.phase === 'writeFailed' ? 'error' : 'wait'
    if (name === 'drawing') return state.phase === 'drawing' ? 'now' : ['saving', 'saved', 'saveFailed'].includes(state.phase) ? 'done' : 'wait'
    return state.phase === 'saving' ? 'now' : state.phase === 'saved' ? 'done' : state.phase === 'saveFailed' ? 'error' : 'wait'
  }
  const rows = [
    ['writing', 'Writing the story', state.phase === 'writing' ? 'Usually under half a minute.' : state.total ? `Written — ${state.total} pages.` : ''],
    ['drawing', 'Drawing the pictures', `${state.phase === 'drawing' ? `${drawingDone} of ${state.total} ready. Pages are drawn at the same time.` : state.total ? `Finished ${state.total} pages.` : 'One per page.'}${styleNote}`],
    ['saving', 'Saving to your library', state.phase === 'saveFailed' ? 'Saving failed.' : '']
  ]
  return <ol className='sb-steps' aria-live='polite'>{rows.map(([key, title, detail]) => <li key={key} className={`is-${stage(key)}`}><span className='sb-step-icon'>{stage(key) === 'now' ? <i className='sb-spinner' /> : stage(key) === 'done' ? <Icon name='check' /> : stage(key) === 'error' ? '!' : '·'}</span><span><b>{title}</b>{detail && <small>{detail}</small>}</span></li>)}</ol>
}

const SurpriseIcon = () => <svg className='sb-icon' viewBox='0 0 24 24' aria-hidden='true'><rect x='4' y='4' width='16' height='16' rx='3' /><path d='M8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01' strokeWidth='2.6' /></svg>

const StylePicker = ({ value, onChange }) => (
  <fieldset className='sb-styles'>
    <legend>Picture style <span aria-hidden='true'>{findStyle(value)?.label || 'Surprise me'}</span></legend>
    <div className='sb-styles__grid'>
      {[...IMAGE_STYLES, { id: SURPRISE, label: 'Surprise me' }].map(({ id, label, thumb }) => (
        <label className='sb-style' key={id} title={label}>
          <input type='radio' name='sb-style' value={id} checked={value === id} onChange={() => onChange(id)} />
          <span className='sb-style__tile'>{thumb ? <img src={thumb} alt='' width='128' height='128' /> : <SurpriseIcon />}</span>
          <span className='sb-sr'>{label}</span>
        </label>
      ))}
    </div>
  </fieldset>
)

const Compose = () => {
  const navigate = useNavigate()
  const { api, seedStory } = useStories()
  const [idea, setIdea] = useState('')
  const [styleChoice, setStyleChoice] = useState(readStyleChoice)
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  const onSaved = useCallback((story) => {
    seedStory(story)
    const missing = story.pages.map((page, index) => page.image ? null : index + 1).filter(Boolean)
    navigate(`/story/${story.id}/1`, { replace: true, state: { saved: true, missing } })
  }, [navigate, seedStory])
  const generation = useStoryGeneration({ api, onSaved })
  const active = generation.state.phase !== 'idle'
  const chooseStyle = (choice) => { setStyleChoice(choice); saveStyleChoice(choice) }
  const submit = (event) => { event?.preventDefault(); if (idea.trim() && !active) generation.start(idea, resolveStyle(styleChoice)) }
  const chosen = findStyle(styleChoice)
  const handleKeyDown = (event) => { if (event.key === 'Enter' && !event.shiftKey) submit(event) }
  const state = generation.state

  return (
    <div className='sb-page sb-page--paper'><AppBar /><main className='sb-stage sb-stage--single'><div className='sb-spread sb-compose'>
      <section className={`sb-pageleaf sb-pageleaf--verso ${active ? 'show-mobile' : ''}`}><div className='sb-running'>New story</div>{active
        ? <div className='sb-slots'><div className='sb-slots__row' style={{ '--slot-count': state.total || 3 }}>{Array.from({ length: state.total || 3 }, (_, index) => <div className={`sb-slot ${state.done[index] ? 'is-done' : ''}`} key={index}>{state.done[index] ? <Icon name='check' /> : state.phase === 'drawing' ? <span><i className='sb-dot' />Drawing</span> : null}<em>{state.total ? index + 1 : ''}</em></div>)}</div><p>{state.phase === 'writing' ? 'Pages appear once the story is written.' : 'Pictures land here as each one is finished.'}</p></div>
        : chosen
          ? <figure className='sb-sample'><img src={chosen.sample} alt='' /><figcaption>{chosen.label}</figcaption></figure>
          : <div className='sb-compose-idle'><ProductEmblem id='storybook' /><p>Each page gets its own picture. They’ll appear here as they’re drawn.</p></div>}<div className='sb-folio' />
      </section>
      <div className='sb-gutter' />
      <section className='sb-pageleaf sb-pageleaf--recto'><div className='sb-running' /><div className='sb-storytext sb-compose-text'>{!active
        ? <><h1>What’s the story about?</h1>{!online && <div className='sb-generation-error' role='status'><b>You’re offline.</b><span>Reconnect before writing a story. Story Book doesn’t store private stories offline.</span></div>}<form onSubmit={submit}><label className='sb-sr' htmlFor='story-idea'>Story idea</label><textarea id='story-idea' rows='3' maxLength='300' value={idea} onChange={(event) => setIdea(event.target.value)} onKeyDown={handleKeyDown} placeholder='A lighthouse that forgets how to shine the night before a storm…' /><div className='sb-counter'><span>Enter to write · Shift+Enter for a new line</span><span>{idea.length} / 300</span></div><StylePicker value={styleChoice} onChange={chooseStyle} /><p className='sb-help'>You’ll get a short story, a few pages long, with a picture for each page. It’s saved to your library as soon as it’s ready.</p><div className='sb-compose-actions'><Button variant='gold' disabled={!idea.trim() || !online} type='submit'>Write the story</Button><Link className='sb-quiet' to='/'>Cancel</Link></div></form></>
        : <><p className='sb-idea'>“{state.idea}”</p><GenerationSteps state={state} />{state.phase === 'writeFailed' && <><div className='sb-generation-error'><b>Nothing was written, and nothing was saved.</b><span>Your idea is still here. It’s usually a brief hiccup — try again.</span></div><div className='sb-compose-actions'><Button variant='gold' onClick={() => generation.start(state.idea, state.style)}>Try again</Button><button className='sb-quiet' onClick={() => { generation.reset(); setIdea(state.idea) }}>Edit the idea</button></div></>}{state.phase === 'saveFailed' && <><div className='sb-generation-error'><b>Your story is written but not saved yet.</b><span>Leaving this page now would lose it.</span></div><div className='sb-compose-actions'><Button variant='gold' onClick={generation.retrySave}>Try saving again</Button></div></>}{['writing', 'drawing', 'saving'].includes(state.phase) && <p className='sb-help'>Stay on this page until it’s saved. It opens at page one when it’s ready.</p>}</>}
                                                                                        </div>
      </section>
    </div>
    </main>
    </div>
  )
}

const Reader = () => {
  const { id, page: pageParam } = useParams()
  const { getStory, renameStory, deleteStory, updateShare, api } = useStories()
  const [sharing, setSharing] = useState(false)
  const closeShare = useCallback(() => setSharing(false), [])
  const navigate = useNavigate()
  const location = useLocation()
  const [story, setStory] = useState(null)
  const [status, setStatus] = useState('loading')
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [renewing, setRenewing] = useState(false)
  const closeSounds = useCallback(() => setRenewing(false), [])
  const [direction, setDirection] = useState('')

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    getStory(id).then((loaded) => { if (!cancelled) { setStory(loaded); setStatus('ready') } }).catch((error) => { if (!cancelled) setStatus(error.status === 404 ? 'not-found' : 'error') })
    return () => { cancelled = true }
  }, [getStory, id])

  const requested = Number.parseInt(pageParam || '1', 10)
  const total = story?.pages?.length || 1
  const page = Math.min(Math.max(Number.isInteger(requested) ? requested : 1, 1), total)
  useEffect(() => {
    if (!story || page === requested) return
    navigate(`/story/${id}/${page}`, { replace: true })
  }, [id, navigate, page, requested, story])
  useEffect(() => { if (story) setReadingPosition(story.id, page, total) }, [page, story, total])

  const advance = (next) => {
    setDirection('next')
    navigate(`/story/${id}/${next}`)
  }
  const narration = useNarration({ api, storyId: id, page, total, onAdvance: advance })
  const turn = useCallback((next) => {
    if (next < 1 || next > total || next === page) return
    setDirection(next > page ? 'next' : 'prev')
    narration.stop()
    navigate(`/story/${id}/${next}`)
  }, [id, navigate, narration, page, total])
  const gestures = usePageTurning({ page, turn, disabled: deleting || sharing || renewing })

  if (status === 'loading') return <div className='sb-page'><ReadingBar title='' /><main className='sb-reader-loading' aria-label='Loading story'><i /></main></div>
  if (status === 'not-found') return <NotFound story />
  if (status === 'error') return <div className='sb-page'><AppBar /><main className='sb-desk'><article className='sb-leaf sb-lost'><h1>This story didn’t load.</h1><p>Check your connection, then try again.</p><Button variant='ghost' onClick={() => window.location.reload()}>Try again</Button></article></main></div>

  const saveRename = async (title) => {
    const summary = await renameStory(story.id, title)
    setStory((value) => ({ ...value, title: summary.title }))
  }
  const newSounds = () => {
    narration.stop()
    setRenewing(true)
  }
  const soundsMade = () => {
    narration.forgetSounds()
    narration.setSounds(true)
  }
  const remove = async () => { await deleteStory(story.id); navigate('/', { replace: true, state: { deleted: story.title } }) }

  return (
    <div className='sb-page sb-reader' {...gestures}>
      <ReadingBar title={story.title} saved={location.state?.saved} renaming={renaming} story={story} onShare={() => setSharing(true)} onRename={() => setRenaming(true)} onCancelRename={() => setRenaming(false)} onSaveRename={saveRename} onDelete={() => setDeleting(true)} onNewSounds={newSounds} narration={narration} />
      <ReadingSpread
        storyKey={id}
        title={story.title}
        byline={`${formatDate(story.createdAt, true)} · ${total} pages`}
        pages={story.pages.map((item) => ({ text: item.reply, image: item.image }))}
        page={page}
        direction={direction}
        onTurn={turn}
        narration={narration}
        ending={<><Link className='br-button br-button--ghost br-button--small' to='/new'>Write another story</Link><Link className='br-button br-button--ghost br-button--small' to='/'>Back to stories</Link></>}
        pageBarExtra={<ReadAloud narration={narration} />}
      />
      {deleting && <ConfirmDialog story={story} onCancel={() => setDeleting(false)} onConfirm={remove} />}
      {sharing && <ShareDialog storyId={story.id} title={story.title} api={api} accountUrl={destinations.account.url} onShareChange={updateShare} onClose={closeShare} />}
      {renewing && <NewSoundsDialog title={story.title} make={(options) => api.makeSounds(story.id, { replace: true, ...options })} onMade={soundsMade} onClose={closeSounds} />}
    </div>
  )
}

const ReadingBar = ({ title, saved, renaming, story, onShare, onRename, onCancelRename, onSaveRename, onDelete, onNewSounds, narration }) => <header className='sb-readingbar'><div className='sb-readingbar__inner'><div className='sb-readingbar__left'><Link to='/' className='sb-back'><Icon name='back' />Stories</Link>{saved && <span className='sb-saved'><Icon name='check' />Saved to your library</span>}</div>{renaming ? <RenameField story={story} onCancel={onCancelRename} onSave={onSaveRename} /> : <div className='sb-readingbar__title'>{title}</div>}<div className='sb-readingbar__right'>{narration && <span className='sb-desktop-only'><ReadAloud narration={narration} /></span>}{story && <StoryMenu story={story} onShare={onShare} onRename={onRename} onDelete={onDelete} onNewSounds={onNewSounds} />}<span className='sb-desktop-only'><AppSwitcher destinations={destinations} current='storybook' /></span><AccountMenu destinations={destinations} themeControl /></div></div></header>

const NotFound = ({ story = false }) => <div className='sb-page'><AppBar /><main className='sb-desk'><article className='sb-leaf sb-lost'><h1>{story ? 'This story isn’t in your library.' : 'That page has wandered off.'}</h1><p>{story ? 'It may have been deleted, or the link belongs to someone else’s account.' : 'There’s no Story Book page at this address.'}</p><Link className='br-button br-button--ghost' to='/'><Icon name='back' />Back to stories</Link></article></main></div>

export const StoryRoutes = () => <Routes><Route path='/' element={<Library />} /><Route path='/new' element={<Compose />} /><Route path='/story/:id' element={<Reader />} /><Route path='/story/:id/:page' element={<Reader />} /><Route path='*' element={<NotFound />} /></Routes>

// Share links are read outside the sign-in gate.
export const AppRoutes = () => <Routes><Route path='/shared/:shareId' element={<SharedStory />} /><Route path='/shared/:shareId/:page' element={<SharedStory />} /><Route path='*' element={<AuthBoundary><StoryRoutes /></AuthBoundary>} /></Routes>

export const App = () => <BrowserRouter><AppRoutes /></BrowserRouter>
