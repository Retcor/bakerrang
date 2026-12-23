// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthBoundary, ReadAloud, StoryRoutes } from './App.jsx'

let authState
let storiesState
let generationState
let narrationState

vi.mock('@bakerrang/web-auth', () => ({
  AUTH_STATUS: { LOADING: 'loading', ANONYMOUS: 'anonymous', AUTHENTICATED: 'authenticated' },
  useAuth: () => authState
}))

vi.mock('@bakerrang/web-app-shell', () => ({
  resolveDestinations: () => ({ launcher: { url: 'https://launch.test' }, account: { url: 'https://account.test' }, tools: [] }),
  BrandLink: () => <a href='/'>Story Book</a>,
  ProductEmblem: () => <span data-testid='emblem' />,
  AppSwitcher: () => <button>Switch app</button>,
  AccountMenu: () => <button>Account</button>
}))

vi.mock('./state/StoriesProvider.jsx', () => ({ useStories: () => storiesState }))
vi.mock('./state/useStoryGeneration.js', () => ({ useStoryGeneration: () => generationState }))
vi.mock('./state/useNarration.js', () => ({ useNarration: () => narrationState }))

const story = {
  id: 'story-1',
  title: 'The Lantern Fox',
  createdAt: '2026-09-22T00:00:00.000Z',
  thumbnail: null,
  pages: [{ reply: 'First page.', image: null }, { reply: 'Second page.', image: 'picture' }]
}

const renderRoute = (route = '/') => render(<MemoryRouter initialEntries={[route]}><AuthBoundary><StoryRoutes /></AuthBoundary></MemoryRouter>)

beforeEach(() => {
  authState = { status: 'authenticated', login: vi.fn(), logout: vi.fn(), user: { displayName: 'Reader' } }
  storiesState = {
    stories: [],
    status: 'ready',
    error: null,
    loadStories: vi.fn(),
    getStory: vi.fn().mockResolvedValue(story),
    renameStory: vi.fn().mockImplementation(async (id, title) => ({ ...story, id, title })),
    deleteStory: vi.fn().mockResolvedValue(),
    seedStory: vi.fn(),
    api: {}
  }
  generationState = { state: { phase: 'idle', idea: '', total: 0, done: [], pages: [] }, start: vi.fn(), retrySave: vi.fn(), reset: vi.fn() }
  narrationState = { status: 'idle', timings: null, getTime: () => 0, stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), loadVoices: vi.fn(), start: vi.fn(), voicesStatus: 'idle', voices: null, error: null }
  sessionStorage.clear()
  localStorage.clear()
})

afterEach(cleanup)

describe('Story Book routes and library', () => {
  it('shows the signed-out welcome at / and a true not-found page for an unknown URL', () => {
    authState.status = 'anonymous'
    const first = renderRoute('/')
    expect(screen.getByRole('heading', { name: /Type an idea/ })).not.toBeNull()
    first.unmount()
    renderRoute('/lost-page')
    expect(screen.getByRole('heading', { name: /wandered off/ })).not.toBeNull()
  })

  it.each([
    ['loading', 'Loading your stories', true],
    ['ready', 'Nothing here yet', false],
    ['error', 'Your stories didn’t load', false]
  ])('renders the %s library state', (status, expected, labelled) => {
    storiesState.status = status
    storiesState.error = status === 'error' ? new Error('Network unavailable') : null
    renderRoute('/')
    expect(labelled ? screen.getByLabelText(expected) : screen.getByText(new RegExp(expected))).not.toBeNull()
  })

  it('renders summary rows with the typographic thumbnail fallback and resume position', () => {
    localStorage.setItem('sb.pos.story-1', '2')
    storiesState.stories = [{ id: story.id, title: story.title, createdAt: story.createdAt, pageCount: 2, excerpt: 'First page.', thumbnail: null }]
    renderRoute('/')
    expect(screen.getByText('The Lantern Fox')).not.toBeNull()
    expect(screen.getByText('T')).not.toBeNull()
    expect(screen.getByText(/Stopped at p. 2/)).not.toBeNull()
  })

  it('supports inline rename and irreversible delete confirmation', async () => {
    storiesState.stories = [{ id: story.id, title: story.title, createdAt: story.createdAt, pageCount: 2, excerpt: 'First page.', thumbnail: null }]
    renderRoute('/')
    await userEvent.click(screen.getByRole('button', { name: `Options for ${story.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByLabelText('Story title')
    await userEvent.clear(input)
    await userEvent.type(input, 'Fox at Dawn')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(storiesState.renameStory).toHaveBeenCalledWith(story.id, 'Fox at Dawn')

    await userEvent.click(screen.getByRole('button', { name: `Options for ${story.title}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete story' }))
    expect(screen.getByRole('alertdialog')).not.toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Delete story' }))
    expect(storiesState.deleteStory).toHaveBeenCalledWith(story.id)
  })
})

describe('authoring and reading', () => {
  it('renders actual generation stages and failure recovery', () => {
    generationState.state = { phase: 'drawing', idea: 'A fox', total: 3, done: [true, false, false], pages: [] }
    const first = renderRoute('/new')
    expect(screen.getByText('1 of 3 ready. Pages are drawn at the same time.')).not.toBeNull()
    first.unmount()
    generationState.state = { phase: 'saveFailed', idea: 'A fox', total: 3, done: [true, true, true], pages: [], story }
    renderRoute('/new')
    expect(screen.getByText(/written but not saved yet/)).not.toBeNull()
  })

  it('loads a deep-linked story, navigates pages, and stops narration before turning', async () => {
    renderRoute('/story/story-1/1')
    await screen.findByRole('heading', { name: story.title })
    await userEvent.click(screen.getAllByRole('button', { name: 'Next page' })[0])
    expect(narrationState.stop).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('The end.')).not.toBeNull())
    expect(screen.getAllByRole('button', { name: 'Next page' }).every((button) => button.disabled)).toBe(true)
  })

  it('shows the owner-safe missing-story state', async () => {
    const error = Object.assign(new Error('missing'), { status: 404 })
    storiesState.getStory.mockRejectedValue(error)
    renderRoute('/story/missing/1')
    expect(await screen.findByRole('heading', { name: /isn’t in your library/ })).not.toBeNull()
  })
})

describe('picture style picker', () => {
  const writeButton = () => screen.getByRole('button', { name: 'Write the story' })
  const radio = (name) => screen.getByRole('radio', { name })

  it('offers thirteen named choices and defaults to Surprise me', () => {
    renderRoute('/new')
    expect(screen.getByRole('group', { name: /Picture style/ })).not.toBeNull()
    expect(screen.getAllByRole('radio')).toHaveLength(13)
    expect(radio('Surprise me').checked).toBe(true)
    expect(screen.getByText(/Each page gets its own picture/)).not.toBeNull()
  })

  it('shows the chosen style, sends it and remembers it', async () => {
    const first = renderRoute('/new')
    await userEvent.click(radio('Comic book'))
    expect(document.querySelector('.sb-styles legend span').textContent).toBe('Comic book')
    expect(document.querySelector('.sb-sample figcaption').textContent).toBe('Comic book')
    expect(document.querySelector('.sb-sample img').getAttribute('src')).toContain('comic.webp')
    await userEvent.type(screen.getByLabelText('Story idea'), 'A fox')
    await userEvent.click(writeButton())
    expect(generationState.start).toHaveBeenCalledWith('A fox', 'comic')

    first.unmount()
    renderRoute('/new')
    expect(radio('Comic book').checked).toBe(true)
  })

  // Arrow keys are the browser's own behaviour for native radios sharing a name,
  // which jsdom does not implement.
  it('is one native radio group, usable from the keyboard', async () => {
    renderRoute('/new')
    expect(screen.getAllByRole('radio').every((input) => input.type === 'radio' && input.name === 'sb-style')).toBe(true)
    radio('Colored pencil').focus()
    await userEvent.keyboard(' ')
    expect(radio('Colored pencil').checked).toBe(true)
    expect(localStorage.getItem('sb.style')).toBe('colored-pencil')
  })

  it('picks a real style for Surprise me and keeps the choice on Surprise me', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    renderRoute('/new')
    await userEvent.type(screen.getByLabelText('Story idea'), 'A fox')
    await userEvent.click(writeButton())
    expect(generationState.start).toHaveBeenCalledWith('A fox', 'comic')
    expect(radio('Surprise me').checked).toBe(true)
    random.mockRestore()
  })

  it('names the style while drawing and keeps it when retrying a failed write', async () => {
    generationState.state = { phase: 'drawing', idea: 'A fox', style: 'clay', total: 3, done: [true, false, false], pages: [] }
    const first = renderRoute('/new')
    expect(screen.getByText('1 of 3 ready. Pages are drawn at the same time. Style: Claymation.')).not.toBeNull()
    first.unmount()

    generationState.state = { phase: 'writeFailed', idea: 'A fox', style: 'clay', total: 0, done: [], pages: [] }
    renderRoute('/new')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(generationState.start).toHaveBeenCalledWith('A fox', 'clay')
  })
})

describe('reader plate', () => {
  it('takes the shape of the picture it holds', async () => {
    renderRoute('/story/story-1/2')
    await screen.findByText('The end.')
    const picture = document.querySelector('.sb-plate img')
    Object.defineProperties(picture, { naturalWidth: { value: 560 }, naturalHeight: { value: 753 } })
    fireEvent.load(picture)
    expect(Number(picture.style.getPropertyValue('--sb-ratio'))).toBeCloseTo(560 / 753)
  })
})

describe('read aloud menu', () => {
  it('covers loading, no-voice, error, and available cloned-voice states', async () => {
    const states = [
      [{ ...narrationState, voicesStatus: 'loading' }, /Loading your voices/],
      [{ ...narrationState, voicesStatus: 'ready', voices: [] }, /haven’t added one yet/],
      [{ ...narrationState, voicesStatus: 'error' }, /voices didn’t load/],
      [{ ...narrationState, voicesStatus: 'ready', voices: [{ id: 'v1', name: 'My voice', isPrimary: true }] }, /My voice/]
    ]
    for (const [state, expected] of states) {
      const view = render(<ReadAloud narration={state} />)
      await userEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
      expect(screen.getByText(expected)).not.toBeNull()
      view.unmount()
    }
  })
})

describe('read aloud playback controls', () => {
  const setup = (status) => {
    const narration = { ...narrationState, status, voicesStatus: 'ready', voices: [{ id: 'v1', name: 'My voice' }] }
    render(<ReadAloud narration={narration} />)
    return narration
  }

  it('offers a cancellable starting state without the voice menu', async () => {
    const narration = setup('loading')
    expect(screen.queryByRole('menu')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Starting… cancel/ }))
    expect(narration.stop).toHaveBeenCalled()
  })

  it('pauses while playing and works from the keyboard', async () => {
    const narration = setup('playing')
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    expect(narration.pause).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Stop reading' })).toBeNull()
  })

  it('resumes or stops while paused, keeping focus on the main button', async () => {
    const narration = setup('paused')
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(narration.resume).toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Stop reading' }))
    expect(narration.stop).toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Resume' }))
  })

  it('starts the chosen voice from the menu', async () => {
    const narration = setup('idle')
    await userEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'My voice' }))
    expect(narration.start).toHaveBeenCalledWith('v1')
  })

  it('shows the whole page as one block without tags', async () => {
    storiesState.getStory.mockResolvedValue({ ...story, pages: [{ reply: '[whispers] One. Two.', image: null }] })
    narrationState.status = 'playing'
    renderRoute('/story/story-1/1')
    const text = await screen.findByText((content, element) => element.tagName === 'P' && element.textContent === 'One. Two.')
    expect([...text.querySelectorAll('span')].map((word) => word.textContent)).toEqual(['One.', 'Two.'])
    expect(screen.queryByText(/\[whispers\]/)).toBeNull()
  })
})

describe('sharing and keep reading entry points', () => {
  const summary = { id: story.id, title: story.title, createdAt: story.createdAt, pageCount: 2, excerpt: 'First page.', thumbnail: null }

  it.each(['/', '/story/story-1/1'])('opens the share dialog from the story menu on %s', async (route) => {
    storiesState.stories = [summary]
    storiesState.api = { getStory: vi.fn().mockResolvedValue(story) }
    storiesState.updateShare = vi.fn()
    renderRoute(route)
    const trigger = await screen.findByRole('button', { name: `Options for ${story.title}` })
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: 'Share' }))
    expect(await screen.findByRole('button', { name: 'Create link' })).not.toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('labels only shared stories in the library', () => {
    storiesState.stories = [{ ...summary, shared: true }, { ...summary, id: 'story-2' }]
    renderRoute('/')
    expect(screen.getAllByText(/Shared ·/)).toHaveLength(1)
  })

  it('offers a keyboard-operable Keep reading switch beside the voices', async () => {
    const narration = { ...narrationState, keepReading: false, setKeepReading: vi.fn(), voicesStatus: 'ready', voices: [{ id: 'v1', name: 'My voice' }] }
    render(<ReadAloud narration={narration} />)
    await userEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
    const toggle = screen.getByRole('switch', { name: 'Keep reading' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Turns the page and reads on.')).not.toBeNull()
    toggle.focus()
    await userEvent.keyboard(' ')
    expect(narration.setKeepReading).toHaveBeenCalledWith(true)
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'My voice' }))
    expect(narration.start).toHaveBeenCalledWith('v1')
  })
})

describe('sound effects', () => {
  const narration = (extra) => ({ ...narrationState, setSounds: vi.fn(), forgetSounds: vi.fn(), setKeepReading: vi.fn(), voicesStatus: 'ready', voices: [{ id: 'v1', name: 'My voice' }], ...extra })

  it('are a switch beside Keep reading, and loading says when they are being prepared', async () => {
    const state = narration({ sounds: false })
    const view = render(<ReadAloud narration={state} />)
    await userEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
    const toggle = screen.getByRole('switch', { name: 'Sound effects' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Adds background and timed sounds. The first time takes a moment.')).not.toBeNull()
    await userEvent.click(toggle)
    expect(state.setSounds).toHaveBeenCalledWith(true)
    view.unmount()
    render(<ReadAloud narration={narration({ status: 'loading', preparing: true })} />)
    expect(screen.getByRole('button', { name: /Preparing sounds… cancel/ })).not.toBeNull()
  })

  it('offer a background volume only while they are on, separately in each menu', async () => {
    const off = render(<ReadAloud narration={narration({ sounds: false })} />)
    expect(screen.queryByRole('radiogroup', { name: 'Background' })).toBeNull()
    off.unmount()

    const state = narration({ sounds: true, background: 'normal', setBackground: vi.fn() })
    render(<><ReadAloud narration={state} /><ReadAloud narration={state} /></>)
    await userEvent.click(screen.getAllByRole('button', { name: 'Read aloud' })[0])
    const [group, other] = screen.getAllByRole('radiogroup', { name: 'Background' })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([['off', false], ['low', false], ['normal', true]])
    expect(radios[0].name).not.toBe(within(other).getAllByRole('radio')[0].name)
    await userEvent.click(within(group).getByRole('radio', { name: 'Low' }))
    expect(state.setBackground).toHaveBeenCalledWith('low')
  })

  const openDialog = async (makeSounds) => {
    narrationState = narration()
    storiesState.api = { makeSounds }
    renderRoute('/story/story-1/1')
    const trigger = await screen.findByRole('button', { name: `Options for ${story.title}` })
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: 'New sounds' }))
    expect(narrationState.stop).toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: /New sounds for/ }).textContent).toBe(`New sounds for ${story.title}?`)
    expect(screen.getByText(/replaces the story’s background and effects/)).not.toBeNull()
    return trigger
  }
  const make = () => userEvent.click(screen.getByRole('button', { name: 'Make new sounds' }))

  it('can be replaced from the reader, which switches them on', async () => {
    const makeSounds = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({})
    const trigger = await openDialog(makeSounds)
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(screen.queryByText('The end.')).toBeNull()
    await make()
    expect(await screen.findByText('New sounds couldn’t be made. The old ones are still there. Try again.')).not.toBeNull()
    expect(narrationState.setSounds).not.toHaveBeenCalled()
    await make()
    expect(await screen.findByText('New sounds are ready. Press Read aloud to hear them.')).not.toBeNull()
    expect(makeSounds).toHaveBeenLastCalledWith(story.id, { replace: true, signal: expect.any(AbortSignal) })
    expect(narrationState.forgetSounds).toHaveBeenCalled()
    expect(narrationState.setSounds).toHaveBeenCalledWith(true)
    const close = screen.getByRole('button', { name: 'Close' })
    expect(document.activeElement).toBe(close)
    await userEvent.click(close)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('stop being made when the dialog is cancelled', async () => {
    let signal
    await openDialog(vi.fn((id, options) => { signal = options.signal; return new Promise(() => {}) }))
    await make()
    expect(screen.getByText('Making new sounds…')).not.toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(signal.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(narrationState.setSounds).not.toHaveBeenCalled()
  })

  it('are not offered from the library', async () => {
    storiesState.stories = [{ id: story.id, title: story.title, createdAt: story.createdAt, pageCount: 2, excerpt: 'First page.', thumbnail: null }]
    renderRoute('/')
    await userEvent.click(screen.getByRole('button', { name: `Options for ${story.title}` }))
    expect(screen.queryByRole('menuitem', { name: 'New sounds' })).toBeNull()
  })
})
