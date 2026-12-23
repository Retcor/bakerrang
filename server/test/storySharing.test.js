import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import express from 'express'
import { _setAccessDb } from '../client/firestoreClient.js'
import { sanitizeLogUrl } from '../logging/accessLog.js'
import { isAuthenticated } from '../routes/auth.js'
import sharedRouter from '../routes/sharedStories.js'
import storybookRouter from '../routes/storybook.js'
import { _setDb as _setStoryDb } from '../services/storybookService.js'
import { _setDb as _setShareDb } from '../services/storyShareService.js'
import { AUDIO_MAX_BYTES } from '../services/storyRecordingService.js'
import { _setDb as _setVoiceDb, _setHttpClient, deleteVoice } from '../services/textToSpeechService.js'
import { FakeDb } from './helpers/fakeDb.js'

const app = express()
app.use(express.json())
app.use((req, res, next) => {
  const userId = req.get('x-test-user')
  req.user = userId ? { id: userId } : undefined
  req.isAuthenticated = () => Boolean(req.user)
  next()
})
app.use('/storybook', isAuthenticated, storybookRouter)
app.use('/shared', sharedRouter)

let server
let baseUrl
let firestore
let calls

before(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})
after(async () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))

const timed = (text) => ({
  characters: [...text],
  character_start_times_seconds: [...text].map((character, index) => index / 10)
})
const line = (audio, alignment = null) => `${JSON.stringify({ audio_base64: Buffer.from(audio).toString('base64'), alignment })}\n`
const streamOf = (body) => {
  const stream = new PassThrough()
  stream.end(body)
  return { data: stream }
}
const provider = (respond = () => streamOf(line('0123456789', timed('Hush, said the fox.')))) => {
  calls = []
  _setHttpClient(async (url, options) => {
    calls.push({ url, options })
    return typeof url === 'string' ? respond(url, options) : { data: {} }
  })
}

const page = (overrides = {}) => ({ reply: '## **Hush**, said the fox.', image: 'picture-1', narration: '[whispers] Hush, said the fox.', scene: 'secret scene', ...overrides })
const stored = (id, userId, pages = [page(), page({ reply: 'The end.', narration: 'The end.', image: null })]) => ({
  id,
  userId,
  title: 'Fox',
  prompt: 'secret prompt',
  createdAt: '2026-12-01T00:00:00.000Z',
  thumbnail: 'thumb',
  pages,
  style: 'clay',
  characters: [{ name: 'Secret Name', look: 'secret look' }]
})

beforeEach(() => {
  firestore = new FakeDb()
  for (const set of [_setStoryDb, _setShareDb, _setVoiceDb, _setAccessDb]) set(firestore)
  firestore.seed('voices/voice-a', { id: 'voice-a', userId: 'A', name: 'Secret Voice' })
  firestore.seed('voices/voice-a2', { id: 'voice-a2', userId: 'A' })
  firestore.seed('voices/voice-b', { id: 'voice-b', userId: 'B' })
  firestore.seed('storybooks/story-a', stored('story-a', 'A'))
  firestore.seed('storybooks/story-b', stored('story-b', 'B'))
  provider()
})
afterEach(() => { for (const set of [_setStoryDb, _setShareDb, _setVoiceDb, _setAccessDb]) set(); _setHttpClient() })

const request = (path, { user, body, headers = {}, ...options } = {}) => fetch(`${baseUrl}${path}`, {
  ...options,
  headers: { ...headers, ...(user ? { 'x-test-user': user } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined
})
const owner = (method, path, body, user = 'A') => request(`/storybook${path}`, { method, body, user })
const share = async () => (await owner('POST', '/story-a/share')).json()
const record = (pageNumber, voiceId = 'voice-a') => owner('POST', '/story-a/share/recordings', { page: pageNumber, voiceId })
const publish = async () => {
  const { shareId } = await share()
  await record(1)
  await record(2)
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })).status, 200)
  return shareId
}
const recordings = () => firestore.paths().filter((path) => path.startsWith('story_recordings/')).sort()
const isDead = async (path) => {
  const response = await request(path)
  assert.equal(response.status, 404, path)
  assert.deepEqual(await response.json(), { error: 'Not found' }, path)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-robots-tag'), 'noindex')
}

test('every owner route requires sign-in and ownership', async () => {
  await share()
  const routes = [
    ['POST', '/story-a/share'],
    ['POST', '/story-a/share/recordings', { page: 1, voiceId: 'voice-b' }],
    ['PATCH', '/story-a/share', { readAloud: false }],
    ['DELETE', '/story-a/share']
  ]
  const before = firestore.data('storybooks/story-a')
  for (const [method, path, body] of routes) {
    assert.equal((await request(`/storybook${path}`, { method, body })).status, 401, path)
    const foreign = await owner(method, path, body, 'B')
    assert.equal(foreign.status, 404, `${method} ${path}`)
    assert.equal(foreign.headers.get('cache-control'), 'no-store')
    assert.equal((await owner(method, path.replace('story-a', 'missing'), body)).status, 404)
  }
  assert.deepEqual(firestore.data('storybooks/story-a'), before)
  assert.equal(calls.length, 0)
})

test('sharing creates one unguessable link', async () => {
  const first = await share()
  assert.deepEqual(Object.keys(first), ['shareId', 'readAloud', 'voiceId'])
  assert.match(first.shareId, /^[A-Za-z0-9_-]{32}$/)
  assert.equal(first.readAloud, false)
  assert.equal(first.voiceId, null)
  assert.deepEqual(await share(), first)
})

test('a shared story exposes only its title, date, words and pictures', async () => {
  const { shareId } = await share()
  const response = await request(`/shared/${shareId}`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-robots-tag'), 'noindex')
  assert.deepEqual(await response.json(), {
    title: 'Fox',
    createdAt: '2026-12-01T00:00:00.000Z',
    readAloud: false,
    sounds: false,
    pages: [{ text: 'Hush, said the fox.', image: 'picture-1' }, { text: 'The end.', image: null }]
  })
})

test('malformed, unknown, turned-off and unavailable links answer identically', async () => {
  const { shareId } = await share()
  const unknown = 'z'.repeat(32)
  for (const bad of ['short', `${shareId}x`, unknown, '%E0%A4%A', 'a/b/c']) await isDead(`/shared/${bad}`)
  for (const path of ['pages/1/audio', 'pages/1/timings']) {
    await isDead(`/shared/${shareId}/${path}`)
    await isDead(`/shared/${unknown}/${path}`)
  }
  await record(1)
  await record(2)
  // Recorded but read aloud is still off.
  await isDead(`/shared/${shareId}/pages/1/audio`)
  await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })
  for (const number of ['0', '3', '01', 'x']) await isDead(`/shared/${shareId}/pages/${number}/audio`)
  await owner('PATCH', '/story-a/share', { readAloud: false })
  await isDead(`/shared/${shareId}/pages/1/audio`)
  await isDead(`/shared/${shareId}/pages/1/timings`)
  assert.equal(recordings().length, 2)

  assert.equal((await owner('DELETE', '/story-a/share')).status, 200)
  await isDead(`/shared/${shareId}`)
  await isDead(`/shared/${shareId}/pages/1/audio`)
})

test('stopping removes only the share fields and keeps recordings for a new link', async () => {
  const original = firestore.data('storybooks/story-a')
  const shareId = await publish()
  await owner('DELETE', '/story-a/share')
  assert.deepEqual(firestore.data('storybooks/story-a'), original)
  assert.equal(recordings().length, 2)

  provider()
  const next = await share()
  assert.notEqual(next.shareId, shareId)
  assert.equal(next.readAloud, false)
  assert.deepEqual(await (await record(1)).json(), { recorded: false })
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })).status, 200)
  assert.equal(calls.length, 0)
})

test('recording needs a share, a real page and an owned voice', async () => {
  assert.equal((await record(1)).status, 409)
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: false })).status, 409)
  await share()
  assert.equal((await record(3)).status, 400)
  assert.equal((await record(0)).status, 400)
  assert.equal((await record(1, 'voice-b')).status, 404)
  assert.equal((await record(1, '../x')).status, 400)
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: 'yes' })).status, 400)
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-b' })).status, 404)
  assert.equal(calls.length, 0)
})

test('a page is recorded once, at a quality that fits its length', async () => {
  await share()
  const response = await record(1)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { recorded: true })
  assert.match(calls[0].url, /voice-a\/stream\/with-timestamps\?output_format=mp3_44100_96$/)
  assert.equal(calls[0].options.data.text, '[whispers] Hush, said the fox.')
  const saved = firestore.data('story_recordings/story-a_1_voice-a')
  assert.equal(Buffer.from(saved.audio).toString(), '0123456789')
  assert.deepEqual(saved.words, ['Hush,', 'said', 'the', 'fox.'])
  assert.equal(saved.starts.length, 4)
  assert.equal(saved.userId, 'A')
  assert.equal(saved.voiceId, 'voice-a')

  assert.deepEqual(await (await record(1)).json(), { recorded: false })
  assert.equal(calls.length, 1)

  const long = 'word '.repeat(300).trim()
  firestore.seed('storybooks/story-a', { ...firestore.data('storybooks/story-a'), pages: [page({ reply: long, narration: long })] })
  await record(1)
  assert.match(calls[1].url, /output_format=mp3_44100_32$/)
})

test('a truncated, empty or failed stream saves nothing and leaks nothing', async (t) => {
  const logged = []
  t.mock.method(console, 'error', (...args) => logged.push(JSON.stringify(args)))
  const { shareId } = await share()
  const broken = () => {
    const stream = new PassThrough()
    stream.write(line('abc'))
    setImmediate(() => stream.destroy(new Error('Hush, said the fox.')))
    return { data: stream }
  }
  const failures = [
    broken,
    () => streamOf(`${line('abc')}{"audio_base64":"ab`),
    () => streamOf(''),
    () => streamOf('{"error":"Hush"}\n'),
    () => { throw Object.assign(new Error('Hush, said the fox.'), { response: { status: 500 } }) }
  ]
  for (const respond of failures) {
    provider(respond)
    assert.equal((await record(1)).status, 502)
  }
  assert.deepEqual(recordings(), [])
  assert.equal(logged.length, failures.length)
  assert.equal(/Hush/.test(logged.join('')), false)
  assert.equal(logged.join('').includes(shareId), false)
})

test('audio too large for one document is refused', async () => {
  await share()
  provider(() => streamOf(line(Buffer.alloc(AUDIO_MAX_BYTES + 1))))
  const response = await record(1)
  assert.equal(response.status, 413)
  assert.deepEqual(await response.json(), { error: 'This page is too long to record' })
  assert.deepEqual(recordings(), [])
  provider(() => streamOf(line(Buffer.alloc(AUDIO_MAX_BYTES))))
  assert.equal((await record(1)).status, 200)
})

test('an owner who leaves stops generation and nothing is saved', async () => {
  await share()
  const stream = new PassThrough()
  let signal
  let started
  const reached = new Promise((resolve) => { started = resolve })
  provider((url, options) => {
    signal = options.signal
    stream.write(line('abc'))
    started()
    return { data: stream }
  })
  const controller = new AbortController()
  const pending = request('/storybook/story-a/share/recordings', { method: 'POST', user: 'A', body: { page: 1, voiceId: 'voice-a' }, signal: controller.signal })
  await reached
  const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve))
  controller.abort()
  await assert.rejects(pending)
  await aborted
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(stream.destroyed, true)
  assert.deepEqual(recordings(), [])
})

test('read aloud turns on only when every speakable page is current', async () => {
  firestore.seed('storybooks/story-a', stored('story-a', 'A', [page(), page(), page({ reply: '[sighs]', narration: '[sighs]' })]))
  const { shareId } = await share()
  const on = () => owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })
  await record(1)
  assert.equal((await on()).status, 409)
  await record(2)
  assert.deepEqual(await (await record(3)).json(), { recorded: false })
  assert.deepEqual(await (await on()).json(), { shareId, readAloud: true, voiceId: 'voice-a' })
  assert.equal((await (await request(`/shared/${shareId}`)).json()).readAloud, true)
})

test('shared audio and timings are served, in ranges when asked', async () => {
  const shareId = await publish()
  provider()
  const path = `/shared/${shareId}/pages/1/audio`
  const whole = await request(path)
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'audio/mpeg')
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  assert.equal(whole.headers.get('content-length'), '10')
  assert.equal(await whole.text(), '0123456789')

  for (const [range, body, header] of [['bytes=0-1', '01', 'bytes 0-1/10'], ['bytes=4-', '456789', 'bytes 4-9/10'], ['bytes=-3', '789', 'bytes 7-9/10'], ['bytes=8-99', '89', 'bytes 8-9/10']]) {
    const part = await request(path, { headers: { range } })
    assert.equal(part.status, 206, range)
    assert.equal(part.headers.get('content-range'), header)
    assert.equal(part.headers.get('content-length'), String(body.length))
    assert.equal(await part.text(), body)
  }
  const past = await request(path, { headers: { range: 'bytes=20-30' } })
  assert.equal(past.status, 416)
  assert.equal(past.headers.get('content-range'), 'bytes */10')
  for (const range of ['bytes=0-1,4-5', 'nonsense']) assert.equal((await request(path, { headers: { range } })).status, 200)

  const timings = await (await request(`/shared/${shareId}/pages/1/timings`)).json()
  assert.deepEqual(Object.keys(timings), ['words', 'starts', 'done'])
  assert.deepEqual(timings.words, ['Hush,', 'said', 'the', 'fox.'])
  assert.equal(timings.done, true)
  assert.equal(calls.length, 0)
})

test('no public route ever reaches a provider', async () => {
  const shareId = await publish()
  firestore.remove('story_recordings/story-a_1_voice-a')
  provider()
  for (const path of ['', '/pages/1/audio', '/pages/1/timings', '/pages/2/audio', '/pages/9/audio']) await request(`/shared/${shareId}${path}`)
  await isDead(`/shared/${shareId}/pages/1/audio`)
  assert.equal(calls.length, 0)
})

test('changed words, another voice or a missing voice record silence the recording', async () => {
  const shareId = await publish()
  const story = firestore.data('storybooks/story-a')
  firestore.seed('storybooks/story-a', { ...story, pages: [page({ narration: 'Different words.' }), story.pages[1]] })
  await isDead(`/shared/${shareId}/pages/1/audio`)
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: true })).status, 409)

  // A second voice is kept beside the first, so what is published does not change.
  assert.equal((await record(1, 'voice-a2')).status, 200)
  assert.equal(firestore.data('storybooks/story-a').shareReadAloud, true)
  assert.equal((await request(`/shared/${shareId}/pages/2/audio`)).status, 200)
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a2' })).status, 409)

  await record(1)
  firestore.remove('voices/voice-a')
  await isDead(`/shared/${shareId}/pages/1/audio`)
  assert.equal((await (await request(`/shared/${shareId}`)).json()).readAloud, false)
})

test('deleting a voice deletes its recordings and turns read aloud off', async () => {
  const shareId = await publish()
  firestore.seed('story_recordings/story-b_1', { userId: 'B', storyId: 'story-b', voiceId: 'voice-a' })
  provider()
  await deleteVoice('A', 'voice-a')
  assert.equal(firestore.data('storybooks/story-a').shareReadAloud, false)
  assert.deepEqual(recordings(), ['story_recordings/story-b_1'])
  assert.equal(firestore.data('voices/voice-a'), undefined)
  await isDead(`/shared/${shareId}/pages/1/audio`)
})

test('a failed recording cleanup fails the voice deletion, which can be retried', async () => {
  await publish()
  provider()
  const remove = firestore.remove.bind(firestore)
  firestore.remove = (path) => {
    if (path.startsWith('story_recordings/')) throw new Error('unavailable')
    remove(path)
  }
  await assert.rejects(deleteVoice('A', 'voice-a'))
  assert.equal(firestore.data('storybooks/story-a').shareReadAloud, false)
  assert.notEqual(firestore.data('voices/voice-a'), undefined)
  firestore.remove = remove
  await deleteVoice('A', 'voice-a')
  assert.deepEqual(recordings(), [])
})

test('deleting a story deletes its recordings', async () => {
  const shareId = await publish()
  firestore.seed('story_recordings/other_1', { userId: 'A', storyId: 'other', voiceId: 'voice-a' })
  assert.equal((await owner('DELETE', '/story-a')).status, 200)
  assert.deepEqual(recordings(), ['story_recordings/other_1'])
  await isDead(`/shared/${shareId}`)
})

test('a save keeps the share and never takes share fields from the body', async () => {
  const { id, userId, ...input } = stored('story-a', 'A')
  const forged = { shareId: 'f'.repeat(32), shareReadAloud: true, shareVoiceId: 'voice-b' }
  const save = (storyId) => owner('POST', '', { id: storyId, ...input, ...forged })

  assert.equal((await save('story-new')).status, 200)
  assert.equal((await save('story-a')).status, 200)
  for (const storyId of ['story-new', 'story-a']) {
    const saved = firestore.data(`storybooks/${storyId}`)
    for (const key of Object.keys(forged)) assert.equal(key in saved, false, key)
  }

  await publish()
  const shared = firestore.data('storybooks/story-a')
  assert.equal((await save('story-a')).status, 200)
  const resaved = firestore.data('storybooks/story-a')
  assert.deepEqual([resaved.shareId, resaved.shareReadAloud, resaved.shareVoiceId], [shared.shareId, true, 'voice-a'])
  await owner('PATCH', '/story-a', { title: 'New title' })
  assert.equal(firestore.data('storybooks/story-a').shareId, shared.shareId)
})

test('library summaries mark only shared stories', async () => {
  const list = async () => (await owner('GET', '?view=summary')).json()
  const plain = (await list())[0]
  assert.deepEqual(Object.keys(plain), ['id', 'title', 'createdAt', 'pageCount', 'excerpt', 'thumbnail'])
  await share()
  assert.deepEqual((await list())[0], { ...plain, shared: true })
})

test('share links are redacted from logs and served without sign-in', () => {
  const shareId = 'k'.repeat(32)
  assert.equal(sanitizeLogUrl(`/shared/${shareId}`), '/shared/:shareId')
  assert.equal(sanitizeLogUrl(`/Shared/${shareId}/pages/2/audio?x=1`), '/Shared/:shareId/pages/2/audio?x=[redacted]')
  assert.match(readFileSync(new URL('../app.js', import.meta.url), 'utf8'), /app\.use\('\/shared', sharedStoriesRouter\)/)
})

test('a reading saved while its story or voice is being deleted goes too', async () => {
  const late = { userId: 'A', storyId: 'story-a', page: 1, voiceId: 'voice-a' }
  const remove = firestore.remove.bind(firestore)
  for (const [gone, act] of [
    ['voices/voice-a', () => deleteVoice('A', 'voice-a')],
    ['storybooks/story-a', () => owner('DELETE', '/story-a')]
  ]) {
    firestore.remove = (path) => {
      if (path === gone) firestore.seed('story_recordings/story-a_1_voice-a', late)
      remove(path)
    }
    await act()
    assert.equal(firestore.data(gone), undefined)
    assert.deepEqual(recordings(), [], gone)
  }
})
