// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from './App.jsx'

let authState
let storiesState

vi.mock('@bakerrang/web-auth', () => ({
  AUTH_STATUS: { LOADING: 'loading', ANONYMOUS: 'anonymous', AUTHENTICATED: 'authenticated' },
  useAuth: () => authState
}))
vi.mock('@bakerrang/web-app-shell', () => ({
  resolveDestinations: () => ({ launcher: { url: 'https://launch.test' }, account: { url: 'https://account.test' }, tools: [] }),
  BrandLink: () => <a href='/'>Story Book</a>,
  ProductEmblem: () => <span />,
  AppSwitcher: () => <button>Switch app</button>,
  AccountMenu: () => <button>Account</button>
}))
vi.mock('./state/StoriesProvider.jsx', () => ({ useStories: () => storiesState }))

const shared = {
  title: 'The Lantern Fox',
  createdAt: '2026-09-22T12:00:00.000Z',
  readAloud: true,
  pages: [{ text: 'First page.', image: 'picture' }, { text: 'Second page.', image: null }]
}
let api
let players

beforeEach(() => {
  authState = { status: 'anonymous', login: vi.fn() }
  api = {
    getSharedStory: vi.fn().mockResolvedValue(shared),
    sharedAudioUrl: (id, page) => `/shared/${id}/pages/${page}/audio`,
    sharedTimings: vi.fn().mockResolvedValue({ words: [], starts: [], done: true })
  }
  storiesState = { api }
  players = []
  vi.stubGlobal('Audio', function () {
    const audio = { play: vi.fn().mockResolvedValue(), pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn(), src: '' }
    players.push(audio)
    return audio
  })
  localStorage.clear()
  sessionStorage.clear()
  document.title = 'Story Book'
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const open = (path = '/shared/link') => render(<MemoryRouter initialEntries={[path]}><AppRoutes /></MemoryRouter>)
const ready = () => screen.findByRole('heading', { name: shared.title })
// The controls are in the top bar on a desktop and the bottom one on a phone.
const bar = (role = 'banner', name) => within(screen.getByRole(role, { name }))
const next = () => screen.getAllByRole('button', { name: 'Next page' })[0]

describe('shared story', () => {
  it.each(['anonymous', 'authenticated', 'loading'])('reads the same when auth is %s, with no account controls', async (status) => {
    authState.status = status
    open()
    await ready()
    expect(api.getSharedStory).toHaveBeenCalledWith('link')
    expect(bar().getByRole('button', { name: 'Read aloud' })).not.toBeNull()
    expect(bar().getByRole('switch', { name: 'Keep reading' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('link', { name: 'Made with Story Book' }).getAttribute('href')).toBe('/')
    for (const name of [/Account/, /Switch app/, /Sign in/, /Options for/]) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Stories' })).toBeNull()
    expect(sessionStorage.getItem('sb.return')).toBeNull()
  })

  it('turns pages by button, arrow key and swipe, ending without owner actions', async () => {
    open('/shared/link/1')
    await ready()
    await userEvent.click(next())
    expect(screen.getByText('The end.')).not.toBeNull()
    expect(screen.queryByRole('link', { name: /Write another|Back to stories/ })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    await ready()
    // jsdom has no PointerEvent, so a mouse event stands in for a touch swipe.
    const surface = document.querySelector('.sb-reader')
    const point = (type, clientX) => fireEvent(surface, new window.MouseEvent(type, { bubbles: true, clientX, clientY: 100 }))
    point('pointerdown', 300)
    point('pointerup', 100)
    expect(screen.getByText('The end.')).not.toBeNull()
  })

  it('hides read aloud when the story has none', async () => {
    api.getSharedStory.mockResolvedValue({ ...shared, readAloud: false })
    open()
    await ready()
    expect(screen.queryByRole('button', { name: 'Read aloud' })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('plays, pauses and reads on through the pages in one audio element', async () => {
    open()
    await ready()
    await userEvent.click(bar().getByRole('switch', { name: 'Keep reading' }))
    await userEvent.click(bar().getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(players[0]?.play).toHaveBeenCalled())
    expect(players[0].src).toBe('/shared/link/pages/1/audio')
    await act(async () => players[0].onplaying())
    await userEvent.click(bar().getByRole('button', { name: 'Pause' }))
    await userEvent.click(bar().getByRole('button', { name: 'Resume' }))
    await act(async () => players[0].onended())
    await waitFor(() => expect(players[0].src).toBe('/shared/link/pages/2/audio'))
    expect(players).toHaveLength(1)
    expect(screen.getByText('The end.')).not.toBeNull()
    await act(async () => players[0].onplaying())
    await act(async () => players[0].onended())
    expect(bar().getByRole('button', { name: 'Read aloud' })).not.toBeNull()
  })

  it('stops reading when the visitor turns the page', async () => {
    open('/shared/link/1')
    await ready()
    await userEvent.click(bar().getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(players[0]?.play).toHaveBeenCalled())
    await userEvent.click(next())
    expect(players[0].pause).toHaveBeenCalled()
    expect(bar().getByRole('button', { name: 'Read aloud' })).not.toBeNull()
  })

  it('sets the title and asks not to be indexed only while open', async () => {
    const view = open()
    await ready()
    expect(document.title).toBe(shared.title)
    expect(document.head.querySelector('meta[name="robots"]').content).toBe('noindex')
    view.unmount()
    expect(document.title).toBe('Story Book')
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull()
  })

  it('says a dead link is not being shared', async () => {
    api.getSharedStory.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }))
    open()
    expect(await screen.findByRole('heading', { name: 'This story isn’t being shared.' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('offers a retry after a network failure', async () => {
    api.getSharedStory.mockRejectedValueOnce(new Error('offline'))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await ready()).not.toBeNull()
  })

  it('keeps the rest of the app behind sign-in', async () => {
    open('/story/story-1/1')
    expect(screen.getByRole('heading', { name: /Type an idea/ })).not.toBeNull()
  })
})

describe('shared story sounds', () => {
  it('offers the switch, on, only when the story has sounds', async () => {
    api.getSharedStory.mockResolvedValue({ ...shared, sounds: true })
    open()
    await ready()
    const toggle = bar().getByRole('switch', { name: 'Sound effects' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(bar().getByText('Plays background and timed sounds.')).not.toBeNull()
    await userEvent.click(toggle)
    expect(localStorage.getItem('sb.sharedSounds')).toBe('false')
  })

  it('repeats the controls beside the page changer for phones', async () => {
    api.getSharedStory.mockResolvedValue({ ...shared, sounds: true })
    open()
    await ready()
    const bottom = bar('navigation', 'Page controls')
    await userEvent.click(bottom.getByRole('switch', { name: 'Keep reading' }))
    expect(bar().getByRole('switch', { name: 'Keep reading' }).getAttribute('aria-checked')).toBe('true')
    expect(bottom.getByRole('switch', { name: 'Sound effects' })).not.toBeNull()
    await userEvent.click(bottom.getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(players.at(-1)?.play).toHaveBeenCalled())
  })

  it('asks for no sounds when the story has none', async () => {
    api.getSharedStory.mockResolvedValue({ ...shared, sounds: false })
    api.sharedSounds = vi.fn()
    open()
    await ready()
    expect(screen.queryByRole('switch', { name: 'Sound effects' })).toBeNull()
    await userEvent.click(bar().getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(players[0]?.play).toHaveBeenCalled())
    expect(api.sharedSounds).not.toHaveBeenCalled()
  })
})
