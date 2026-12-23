// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StoriesProvider, useStories } from './StoriesProvider.jsx'

vi.mock('@bakerrang/web-auth', () => ({
  AUTH_STATUS: { AUTHENTICATED: 'authenticated', ANONYMOUS: 'anonymous' },
  useAuth: () => auth
}))
const auth = { status: 'authenticated', refresh: vi.fn() }
afterEach(cleanup)

describe('sharing state', () => {
  it('updates the summary and the cached story', async () => {
    const apiClient = { getJson: vi.fn(async (path) => path.includes('summary') ? [{ id: 'a', title: 'Fox' }] : { id: 'a', title: 'Fox' }) }
    const { result } = renderHook(useStories, { wrapper: ({ children }) => <StoriesProvider apiClient={apiClient}>{children}</StoriesProvider> })
    await waitFor(() => expect(result.current.stories).toHaveLength(1))
    await act(() => result.current.getStory('a'))

    act(() => result.current.updateShare('a', { shareId: 'link', readAloud: true, voiceId: 'v' }))
    expect(result.current.stories[0].shared).toBe(true)
    expect(await result.current.getStory('a')).toEqual({ id: 'a', title: 'Fox', shareId: 'link', shareReadAloud: true, shareVoiceId: 'v' })

    act(() => result.current.updateShare('a', null))
    expect(result.current.stories[0]).toEqual({ id: 'a', title: 'Fox' })
    expect(await result.current.getStory('a')).toEqual({ id: 'a', title: 'Fox' })
  })
})
