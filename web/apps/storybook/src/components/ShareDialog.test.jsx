// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShareDialog } from './ShareDialog.jsx'

const shareId = 's'.repeat(32)
const link = `http://localhost:3000/shared/${shareId}`
const voices = [{ id: 'other', name: 'Other' }, { id: 'main', name: 'Main', isPrimary: true }]
let story
let api
let props

beforeEach(() => {
  story = { id: 'a', title: 'Fox', pages: [{ reply: 'One' }, { reply: 'Two' }, { reply: 'Three' }] }
  api = {
    getStory: vi.fn(async () => story),
    createShare: vi.fn(async () => ({ shareId, readAloud: false, voiceId: null })),
    stopSharing: vi.fn(async () => ({ success: true })),
    listVoices: vi.fn(async () => voices),
    recordSharedPage: vi.fn(async () => ({ recorded: true })),
    setShare: vi.fn(async (id, { readAloud, voiceId }) => ({ shareId, readAloud, voiceId: voiceId || null }))
  }
  props = { storyId: 'a', title: 'Fox', api, accountUrl: 'https://account.test', onShareChange: vi.fn(), onClose: vi.fn() }
})
afterEach(() => { cleanup(); delete navigator.share })

const open = () => render(<ShareDialog {...props} />)
const openShared = async (extra = {}) => {
  story = { ...story, shareId, shareReadAloud: false, ...extra }
  const view = open()
  await screen.findByRole('option', { name: 'Main (primary)' })
  return view
}
const toggle = () => screen.getByRole('switch', { name: 'Read aloud' })
const deferredPages = () => {
  const pending = []
  api.recordSharedPage.mockImplementation((id, page, voiceId, { signal }) => new Promise((resolve, reject) => pending.push({ page, signal, resolve, reject })))
  return pending
}

describe('share dialog', () => {
  it('explains the link before making one', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Create link' }))
    expect(api.createShare).toHaveBeenCalledWith('a')
    expect(screen.getByLabelText('Link to this story').value).toBe(link)
    expect(screen.getByLabelText('Link to this story').readOnly).toBe(true)
    expect(props.onShareChange).toHaveBeenLastCalledWith('a', { shareId, readAloud: false, voiceId: null })
    expect(api.recordSharedPage).not.toHaveBeenCalled()
  })

  it('says who can read it and what they see', async () => {
    open()
    expect(await screen.findByText(/Anyone with the link can read this story without signing in\. They see the title, date, words and pictures, and nothing else from your account\./)).not.toBeNull()
  })

  it('takes focus, closes on Escape or the backdrop, and returns focus', async () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const view = open()
    await screen.findByRole('button', { name: 'Create link' })
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(document.querySelector('.sb-scrim'))
    expect(props.onClose).toHaveBeenCalledTimes(2)
    view.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('offers a retry when the story cannot be loaded', async () => {
    api.getStory.mockRejectedValueOnce(new Error('offline'))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Create link' })).not.toBeNull()
  })

  it('copies the link and announces it, or selects it when refused', async () => {
    const user = userEvent.setup()
    await openShared()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await navigator.clipboard.readText()).toBe(link)
    expect(screen.getByText('Link copied.').closest('[role="status"]')).not.toBeNull()

    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('refused'))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    const field = screen.getByLabelText('Link to this story')
    expect(screen.getByText(/The link is selected/)).not.toBeNull()
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, link.length])
  })

  it('offers Send only where the device can', async () => {
    const first = await openShared()
    expect(screen.queryByRole('button', { name: 'Send…' })).toBeNull()
    first.unmount()
    navigator.share = vi.fn().mockRejectedValue(new Error('dismissed'))
    await openShared()
    await userEvent.click(screen.getByRole('button', { name: 'Send…' }))
    expect(navigator.share).toHaveBeenCalledWith({ title: 'Fox', url: link })
  })

  it('confirms before stopping', async () => {
    await openShared()
    await userEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    expect(screen.getByText('The link stops working at once. Sharing again makes a new link.')).not.toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Keep sharing' }))
    expect(api.stopSharing).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    await userEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    expect(api.stopSharing).toHaveBeenCalledWith('a')
    expect(await screen.findByRole('button', { name: 'Create link' })).not.toBeNull()
    expect(props.onShareChange).toHaveBeenLastCalledWith('a', null)
  })

  it('points to Account when there is no voice', async () => {
    api.listVoices.mockResolvedValue([])
    story = { ...story, shareId }
    open()
    expect((await screen.findByRole('link', { name: 'Set up a voice in Account' })).getAttribute('href')).toBe('https://account.test')
    expect(screen.queryByRole('switch')).toBeNull()
  })
})

describe('recording for a shared story', () => {
  it('is off by default with the primary voice, then records page by page', async () => {
    const pending = deferredPages()
    await openShared()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByLabelText('Voice').value).toBe('main')
    expect(screen.getByText('Records the story once in this voice. Anyone with the link can hear it.')).not.toBeNull()
    await userEvent.click(toggle())
    for (const page of [1, 2, 3]) {
      expect(screen.getByText(`Recording page ${page} of 3…`)).not.toBeNull()
      expect(api.setShare).not.toHaveBeenCalled()
      await act(async () => pending[page - 1].resolve({ recorded: true }))
    }
    expect(api.setShare).toHaveBeenCalledWith('a', { readAloud: true, voiceId: 'main' })
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByText(/Recording page/)).toBeNull()

    await userEvent.click(toggle())
    expect(api.setShare).toHaveBeenLastCalledWith('a', { readAloud: false })
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })

  it('leaves the link working after a failure and retries', async () => {
    api.recordSharedPage.mockResolvedValueOnce({}).mockRejectedValueOnce(Object.assign(new Error('This page is too long to record'), { status: 413 }))
    await openShared()
    await userEvent.click(toggle())
    expect((await screen.findByRole('alert')).textContent).toContain('Recording stopped at page 2. This page is too long to record. The link still works, without read aloud.')
    expect(api.setShare).not.toHaveBeenCalled()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByLabelText('Link to this story')).not.toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['Cancel', async () => userEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['the switch', async () => userEvent.click(toggle())],
    ['closing the dialog', async (view) => view.unmount()]
  ])('is cancelled by %s', async (name, cancel) => {
    const pending = deferredPages()
    const view = await openShared()
    await userEvent.click(toggle())
    await cancel(view)
    expect(pending[0].signal.aborted).toBe(true)
    await act(async () => pending[0].resolve({}))
    expect(pending).toHaveLength(1)
    expect(api.setShare).not.toHaveBeenCalled()
  })

  it.each([
    ['turning it on', { shareReadAloud: false }, 'The pages are recorded, but read aloud couldn’t be turned on.'],
    ['turning the old voice off', { shareReadAloud: true, shareVoiceId: 'other' }, 'Read aloud couldn’t be changed.']
  ])('says what happened when %s fails', async (name, state, message) => {
    api.setShare.mockRejectedValue(new Error('offline'))
    await openShared(state)
    if (state.shareReadAloud) {
      await userEvent.selectOptions(screen.getByLabelText('Voice'), 'main')
      await userEvent.click(screen.getByRole('button', { name: 'Record in this voice' }))
    } else await userEvent.click(toggle())
    expect((await screen.findByRole('alert')).textContent).toContain(message)
  })

  it('never offers to record again while the saved voice is being filled in', async () => {
    const seen = []
    const observer = new MutationObserver(() => seen.push(Boolean(screen.queryByText('Record in this voice'))))
    observer.observe(document.body, { childList: true, subtree: true })
    await openShared({ shareReadAloud: true, shareVoiceId: 'main' })
    await waitFor(() => expect(screen.getByLabelText('Voice').value).toBe('main'))
    observer.disconnect()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen).not.toContain(true)
  })

  it('turns read aloud off and records again only once a new voice is confirmed', async () => {
    const pending = deferredPages()
    await openShared({ shareReadAloud: true, shareVoiceId: 'main' })
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Record in this voice' })).toBeNull()
    await userEvent.selectOptions(screen.getByLabelText('Voice'), 'other')
    expect(api.setShare).not.toHaveBeenCalled()
    expect(api.recordSharedPage).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Record in this voice' }))
    expect(api.setShare).toHaveBeenCalledWith('a', { readAloud: false })
    await waitFor(() => expect(pending).toHaveLength(1))
    expect(api.recordSharedPage.mock.calls[0].slice(0, 3)).toEqual(['a', 1, 'other'])
    for (const index of [0, 1, 2]) await act(async () => pending[index].resolve({}))
    expect(api.setShare).toHaveBeenLastCalledWith('a', { readAloud: true, voiceId: 'other' })
  })
})
