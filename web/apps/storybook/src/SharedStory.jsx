import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Button } from '@bakerrang/web-ui'
import { useStories } from './state/StoriesProvider.jsx'
import { useNarration } from './state/useNarration.js'
import { recordedNarration } from './state/narrationSources.js'
import { KeepReadingSwitch, ReadAloud, SoundsSwitch } from './components/ReadAloud.jsx'
import { ReadingSpread, usePageTurning } from './components/ReadingSpread.jsx'
import { formatDate } from './format.js'

const MadeWith = () => <Link className='sb-madewith' to='/'>Made with Story Book</Link>

const Message = ({ heading, children }) => (
  <div className='sb-page'><header className='sb-readingbar sb-sharedbar'><div className='sb-sharedbar__inner'><MadeWith /></div></header><main className='sb-desk'><article className='sb-leaf sb-lost'><h1>{heading}</h1>{children}</article></main></div>
)

// What a link's visitor sees. No account, menu or voices, signed in or not.
const Shared = ({ shareId }) => {
  const { api } = useStories()
  const { page: pageParam } = useParams()
  const navigate = useNavigate()
  const [story, setStory] = useState(null)
  const [status, setStatus] = useState('loading')
  const [direction, setDirection] = useState('')

  const load = useCallback(async (isCurrent = () => true) => {
    setStatus('loading')
    try {
      const loaded = await api.getSharedStory(shareId)
      if (!isCurrent()) return
      setStory(loaded)
      setStatus('ready')
    } catch (error) {
      if (isCurrent()) setStatus(error.status === 404 ? 'gone' : 'error')
    }
  }, [api, shareId])
  useEffect(() => {
    let current = true
    load(() => current)
    return () => { current = false }
  }, [load])

  useEffect(() => {
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex'
    document.head.appendChild(robots)
    return () => robots.remove()
  }, [])
  useEffect(() => {
    if (!story?.title) return undefined
    const previous = document.title
    document.title = story.title
    return () => { document.title = previous }
  }, [story?.title])

  const requested = Number.parseInt(pageParam || '1', 10)
  const total = story?.pages?.length || 1
  const page = Math.min(Math.max(Number.isInteger(requested) ? requested : 1, 1), total)
  useEffect(() => {
    if (story && page !== requested) navigate(`/shared/${shareId}/${page}`, { replace: true })
  }, [navigate, page, requested, shareId, story])

  const hasSounds = Boolean(story?.sounds)
  const source = useMemo(() => recordedNarration(api, shareId, hasSounds), [api, shareId, hasSounds])
  const show = (next) => {
    setDirection(next > page ? 'next' : 'prev')
    navigate(`/shared/${shareId}/${next}`)
  }
  const narration = useNarration({ source, storyId: shareId, page, total, onAdvance: show })
  const turn = useCallback((next) => {
    if (next < 1 || next > total || next === page) return
    setDirection(next > page ? 'next' : 'prev')
    narration.stop()
    navigate(`/shared/${shareId}/${next}`)
  }, [narration, navigate, page, shareId, total])
  const gestures = usePageTurning({ page, turn })

  if (status === 'loading') return <div className='sb-page'><main className='sb-reader-loading' aria-label='Loading story'><i /></main></div>
  if (status === 'gone' || (story && !story.pages?.length)) return <Message heading='This story isn’t being shared.'><p>The link may be incomplete, or whoever shared it has stopped.</p></Message>
  if (status === 'error') return <Message heading='This story didn’t load.'><p>Check your connection, then try again.</p><Button variant='ghost' onClick={() => load()}>Try again</Button></Message>

  const switches = <><KeepReadingSwitch narration={narration} />{story.sounds && <SoundsSwitch narration={narration} shared />}</>

  return (
    <div className={`sb-page sb-reader ${story.readAloud ? 'has-switches' : ''}`} {...gestures}>
      <header className='sb-readingbar sb-sharedbar'>
        <div className='sb-sharedbar__inner'>
          <MadeWith />
          <div className='sb-sharedbar__title'>{story.title}</div>
          <div className='sb-sharedbar__controls sb-desktop-only'>{story.readAloud && <><ReadAloud narration={narration} plain />{switches}</>}</div>
          {narration.error && <p className='sb-sharedbar__error' role='alert'>Couldn’t read this page aloud. Try again.</p>}
        </div>
      </header>
      <ReadingSpread storyKey={shareId} title={story.title} byline={`${formatDate(story.createdAt, true)} · ${total} pages`} pages={story.pages} page={page} direction={direction} onTurn={turn} narration={narration} pageBarExtra={story.readAloud && <><div className='sb-pagebar__switches'>{switches}</div><ReadAloud narration={narration} plain /></>} />
    </div>
  )
}

export const SharedStory = () => {
  const { shareId } = useParams()
  return <Shared key={shareId} shareId={shareId} />
}
