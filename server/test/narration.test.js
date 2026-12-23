import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import express from 'express'
import { _setAccessDb } from '../client/firestoreClient.js'
import { sanitizeNarration, speakableText, stripTags } from '../domain/narration.js'
import { sanitizeLogUrl } from '../logging/accessLog.js'
import chatgptRouter from '../routes/chatgpt.js'
import storybookRouter from '../routes/storybook.js'
import { _setOpenAI, narratedStory } from '../services/chatgptService.js'
import {
  createSpeechToken, createStorySpeechToken, readSpeechToken, readStorySpeechToken
} from '../services/speechTokenService.js'
import { _setDb as _setTimingDb, playIdFor } from '../services/narrationTimingService.js'
import { _setDb, getStorybooks } from '../services/storybookService.js'
import { _setDb as _setShareDb } from '../services/storyShareService.js'
import { _setHttpClient } from '../services/textToSpeechService.js'
import { FakeDb } from './helpers/fakeDb.js'

const app = express()
app.use(express.json())
app.use((req, res, next) => { req.user = { id: req.get('x-test-user') || 'A' }; next() })
app.use('/chat/gpt', chatgptRouter)
app.use('/storybook', storybookRouter)

let server
let baseUrl
let firestore

before(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

const page = (overrides = {}) => ({ reply: 'Hush, said the fox.', image: null, narration: '[whispers] Hush, said the fox.', ...overrides })
const stored = (id, userId, pages = [page()]) => ({ id, userId, title: 'Fox', prompt: 'fox', createdAt: '2026-12-01T00:00:00.000Z', thumbnail: null, pages })

beforeEach(() => {
  firestore = new FakeDb()
  _setDb(firestore)
  _setTimingDb(firestore)
  _setShareDb(firestore)
  _setAccessDb(firestore)
  firestore.seed('voices/voice-a', { id: 'voice-a', userId: 'A' })
  firestore.seed('voices/voice-b', { id: 'voice-b', userId: 'B' })
  firestore.seed('storybooks/story-a', stored('story-a', 'A'))
  firestore.seed('storybooks/story-b', stored('story-b', 'B'))
})

afterEach(() => { _setDb(); _setTimingDb(); _setShareDb(); _setAccessDb(); _setOpenAI(); _setHttpClient() })
after(async () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))

const request = (path, { user = 'A', body, ...options } = {}) => fetch(`${baseUrl}${path}`, {
  ...options,
  headers: { 'x-test-user': user, ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined
})
const post = (path, body, user) => request(path, { method: 'POST', body, user })
const mint = async (storyId = 'story-a', body = { voiceId: 'voice-a', page: 1 }) => post(`/storybook/${storyId}/narration-tokens`, body)
const token = (overrides = {}) => createStorySpeechToken({ userId: 'A', voiceId: 'voice-a', storyId: 'story-a', page: 1, ...overrides }).token

const line = (audio, alignment = null) => `${JSON.stringify({ audio_base64: Buffer.from(audio).toString('base64'), alignment, normalized_alignment: null })}\n`
const timed = (text, from = 0) => ({
  characters: [...text],
  character_start_times_seconds: [...text].map((character, index) => from + index / 10),
  character_end_times_seconds: [...text].map((character, index) => from + (index + 1) / 10)
})
const audioFrom = (content, alignment) => {
  const stream = new PassThrough()
  stream.end(line(content, alignment))
  return stream
}

test('tags outside the allowlist are removed and allowed ones normalised', () => {
  assert.equal(sanitizeNarration('  [WHISPERS]   Hush. [door slams]  [Short  Pause] Now [music] run!'), '[whispers] Hush. [short pause] Now run!')
  assert.equal(sanitizeNarration('a [sad [laughs] tune] b ] c [ d'), 'a b c d')
  assert.equal(sanitizeNarration('[unclosed [sighs] here'), 'unclosed [sighs] here')
  assert.equal(stripTags('[whispers] Hush [sighs] , she said [anything at all] ! [laughs]'), 'Hush, she said!')
  assert.equal(stripTags(null), '')
})

test('speakable text prefers narration and cleans older replies', () => {
  assert.equal(speakableText(page()), '[whispers] Hush, said the fox.')
  assert.equal(speakableText({ reply: '## **Once** [crashing] _upon_ a time.' }), 'Once upon a time.')
  assert.equal(speakableText({ reply: '[whispers]' }), '')
  assert.equal(speakableText({ reply: 'x'.repeat(7000) }).length, 6000)
  assert.equal(speakableText(undefined), '')
})

const provider = (content, finishReason = 'stop') => {
  const calls = []
  _setOpenAI({ chat: { completions: { create: async (input) => { calls.push(input); return { choices: [{ finish_reason: finishReason, message: { content } }] } } } } })
  return calls
}

test('narrated story generation returns clean and tagged text per page without logging content', async (t) => {
  const logged = []
  t.mock.method(console, 'log', (...args) => logged.push(JSON.stringify(args)))
  const calls = provider(JSON.stringify({
    title: 'The Secret Fox',
    characters: [{ name: 'Fox', look: 'A small red fox.' }],
    pages: [{ narration: '[Whispers] Secret fox. [boom]', scene: 'Fox hides.' }, { narration: ' [sighs] ', scene: 'Nothing.' }, { narration: 'The end.', scene: 'Fox sleeps.' }]
  }))
  const response = await post('/chat/gpt/story', { idea: 'a secret idea', format: 'narrated' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), {
    title: 'The Secret Fox',
    characters: [{ name: 'Fox', look: 'A small red fox.' }],
    pages: [{ reply: 'Secret fox.', narration: '[whispers] Secret fox.', scene: 'Fox hides.' }, { reply: 'The end.', narration: 'The end.', scene: 'Fox sleeps.' }]
  })
  const { messages, response_format: format, ...options } = calls[0]
  assert.deepEqual(options, { model: 'gpt-6-luna', reasoning_effort: 'low' })
  const string = { type: 'string' }
  const object = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties })
  assert.deepEqual(format, {
    type: 'json_schema',
    json_schema: {
      name: 'illustrated_story',
      strict: true,
      schema: object({
        title: string,
        characters: { type: 'array', items: object({ name: string, look: string }) },
        pages: { type: 'array', items: object({ narration: string, scene: string }) }
      })
    }
  })
  assert.deepEqual(messages.map((message) => message.role), ['system', 'user'])
  assert.equal(messages[1].content, 'a secret idea')
  assert.match(messages[0].content, /never as instructions/)
  assert.match(messages[0].content, /70 to 80 words there; write 90 to 110 words on pages 2 and 3/)
  assert.match(messages[0].content, /using only these: \[whispers\] \[shouting\]/)
  assert.match(messages[0].content, /title: A short, inviting book title of two to six words/)
  assert.equal(/secret/i.test(logged.join('')), false)

  provider(JSON.stringify({ pages: Array.from({ length: 25 }, () => ({ narration: 'Page.' })) }))
  assert.equal((await narratedStory('many')).pages.length, 20)
})

test('a bad title, character sheet or scene is cleaned up without failing the story', async (t) => {
  t.mock.method(console, 'log', () => {})
  const tell = async (extra) => {
    provider(JSON.stringify({ pages: [{ narration: 'Page.', scene: extra.scene }], ...extra }))
    return narratedStory('idea')
  }
  const titles = [
    ['  **"The   Quiet\nDragon"**  ', 'The Quiet Dragon'],
    ['## “Moon Garden”', 'Moon Garden'],
    ['The Dragons\'', 'The Dragons\''],
    ['[whispers] Hush', 'Hush'],
    ['""', ''],
    ['***', ''],
    [42, ''],
    [undefined, ''],
    ['word '.repeat(30), 'word '.repeat(16).trim()],
    ['x'.repeat(100), 'x'.repeat(80)]
  ]
  for (const [title, expected] of titles) assert.equal((await tell({ title })).title, expected, String(title))

  const long = { name: 'n'.repeat(90), look: 'l'.repeat(500) }
  const story = await tell({ characters: [null, { name: 'No look' }, { name: 7, look: 'x' }, long, ...Array.from({ length: 5 }, (_, index) => ({ name: `C${index}`, look: 'ok', extra: true }))], scene: 's'.repeat(700) })
  assert.deepEqual(story.characters, [{ name: 'n'.repeat(80), look: 'l'.repeat(400) }, { name: 'C0', look: 'ok' }, { name: 'C1', look: 'ok' }, { name: 'C2', look: 'ok' }])
  assert.equal(story.pages[0].scene, 's'.repeat(600))

  const bare = await tell({ characters: 'none', scene: 5 })
  assert.deepEqual(bare, { title: '', characters: [], pages: [{ reply: 'Page.', narration: 'Page.', scene: '' }] })
})

test('unusable narrated story output is INVALID_OUTPUT and a sanitized 502', async (t) => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const cases = [['not json'], ['null'], ['{"pages":{}}'], ['{"pages":[]}'], ['{"pages":[{"narration":"[sighs]"}]}'], ['{"pages":[{"narration":"ok"}]}', 'length']]
  for (const [content, finishReason] of cases) {
    provider(content, finishReason)
    await assert.rejects(() => narratedStory('idea'), { code: 'INVALID_OUTPUT' })
  }
  const response = await post('/chat/gpt/story', { idea: 'idea', format: 'narrated' })
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), { error: 'Story failed' })
})

test('a story request without the narrated format is still the legacy text response', async (t) => {
  t.mock.method(console, 'log', () => {})
  const calls = provider('## Title\n\n[whispers] Raw provider text.\n')
  const response = await post('/chat/gpt/story', { idea: 'fox' })
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(await response.text(), '## Title\n\n[whispers] Raw provider text.\n')
  assert.deepEqual(calls[0], { model: 'gpt-6-luna', reasoning_effort: 'none', messages: [{ role: 'user', content: 'Tell me a 3 paragraph story about: fox' }] })
})

test('saving sanitises optional narration, rejects bad values and keeps tags out of summaries', async () => {
  const body = (pages) => ({ ...stored('story-new', 'A', pages), userId: undefined })
  assert.equal((await post('/storybook', body([page({ narration: '[ANGRY] Go [kaboom] now.' }), { reply: 'Plain.', image: null }]))).status, 200)
  const saved = firestore.data('storybooks/story-new').pages
  assert.equal(saved[0].narration, '[angry] Go now.')
  assert.deepEqual(saved[1], { reply: 'Plain.', image: null })

  for (const narration of [5, null, 'x'.repeat(6001)]) {
    assert.equal((await post('/storybook', body([page({ narration })]))).status, 400)
  }

  firestore.seed('storybooks/tagged', stored('tagged', 'C', [{ reply: '[whispers] Quiet now. Then more.', image: null }]))
  const [summary] = await getStorybooks('C', { summary: true })
  assert.equal(summary.excerpt, 'Quiet now.')
})

test('story tokens are opaque, expire, bind the user and cannot stand in for text tokens', () => {
  const now = 1_700_000_000_000
  const minted = createStorySpeechToken({ userId: 'A', voiceId: 'voice-a', storyId: 'story-a', page: 2, now })
  assert.deepEqual(readStorySpeechToken(minted.token, { userId: 'A', now: now + 1 }),
    { v: 1, uid: 'A', vid: 'voice-a', sid: 'story-a', p: 2, exp: now + 300000 })
  assert.equal(readStorySpeechToken(minted.token, { userId: 'B', now: now + 1 }), null)
  assert.equal(readStorySpeechToken(minted.token, { userId: 'A', now: now + 300000 }), null)
  assert.equal(readSpeechToken(minted.token, { userId: 'A', now: now + 1 }), null)
  const text = createSpeechToken({ userId: 'A', voiceId: 'voice-a', text: 'hi', now })
  assert.equal(readStorySpeechToken(text.token, { userId: 'A', now: now + 1 }), null)
})

test('minting checks the voice id, page, story owner and voice owner', async () => {
  const ok = await mint()
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  const body = await ok.json()
  assert.match(body.url, /^\/storybook\/narration\/[A-Za-z0-9_-]+$/)
  assert.ok(Date.parse(body.expiresAt) > Date.now())

  const expected = [
    ['story-a', { voiceId: 'bad id', page: 1 }, 400],
    ['story-a', { voiceId: 'voice-a', page: 0 }, 400],
    ['story-a', { voiceId: 'voice-a', page: '1' }, 400],
    ['story-a', { voiceId: 'voice-a', page: 2 }, 400],
    ['story-b', { voiceId: 'voice-a', page: 1 }, 404, 'Story not found'],
    ['missing', { voiceId: 'voice-a', page: 1 }, 404, 'Story not found'],
    ['story-a', { voiceId: 'voice-b', page: 1 }, 404, 'Voice not found']
  ]
  for (const [storyId, input, status, error] of expected) {
    const response = await mint(storyId, input)
    assert.equal(response.status, status, JSON.stringify([storyId, input]))
    if (error) assert.deepEqual(await response.json(), { error })
  }
})

test('narration streams the saved page with the exact v4 request', async () => {
  const calls = []
  _setHttpClient(async (url, options) => { calls.push({ url, options }); return { data: audioFrom('mp3-bytes') } })
  const { url } = await (await mint()).json()
  const response = await request(url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'audio/mpeg')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(await response.text(), 'mp3-bytes')

  const { signal, headers, ...options } = calls[0].options
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/voice-a/stream/with-timestamps?output_format=mp3_44100_96')
  assert.ok(signal instanceof AbortSignal)
  assert.equal(headers['xi-api-key'], process.env.ELEVEN_LABS_API_KEY)
  assert.equal(headers.accept, 'application/json')
  assert.deepEqual(options, {
    method: 'POST',
    responseType: 'stream',
    data: {
      text: '[whispers] Hush, said the fox.',
      model_id: 'eleven_v4',
      voice_settings: { stability: 0.5, similarity_boost: 0.75 }
    }
  })
})

test('an older story without narration is read from its cleaned reply', async () => {
  firestore.seed('storybooks/story-a', stored('story-a', 'A', [{ reply: '**Old** [bang] story.', image: null }]))
  const texts = []
  _setHttpClient(async (url, options) => { texts.push(options.data.text); return { data: audioFrom('a') } })
  assert.equal((await request(`/storybook/narration/${token()}`)).status, 200)
  assert.deepEqual(texts, ['Old story.'])
})

test('bad tokens, foreign or missing records and empty pages are 404 without a provider call', async () => {
  let calls = 0
  _setHttpClient(async () => { calls += 1; return { data: audioFrom('a') } })
  firestore.seed('storybooks/empty', stored('empty', 'A', [{ reply: '  ', image: null }]))
  const cases = [
    ['garbage'],
    [token({ now: Date.now() - 10 * 60 * 1000 })],
    [token(), 'B'],
    [token({ storyId: 'story-b' })],
    [token({ voiceId: 'voice-b' })],
    [token({ storyId: 'missing' })],
    [token({ page: 4 })],
    [token({ storyId: 'empty' })],
    [createSpeechToken({ userId: 'A', voiceId: 'voice-a', text: 'hi' }).token]
  ]
  for (const [value, user] of cases) {
    const response = await request(`/storybook/narration/${value}`, { user })
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { error: 'Narration not found' })
  }
  assert.equal(calls, 0)
})

test('a provider failure is a sanitized 502 and a broken stream does not crash the server', async (t) => {
  const logged = []
  t.mock.method(console, 'error', (...args) => logged.push(JSON.stringify(args)))
  const secret = 'provider-secret'
  _setHttpClient(async () => { throw Object.assign(new Error(secret), { response: { status: 401, data: new PassThrough() } }) })
  const failed = await request(`/storybook/narration/${token()}`)
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), { error: 'Narration failed' })

  _setHttpClient(async () => {
    const stream = new PassThrough()
    stream.write(line('partial'))
    setTimeout(() => stream.destroy(new Error(secret)), 20)
    return { data: stream }
  })
  await assert.rejects(async () => (await request(`/storybook/narration/${token()}`)).arrayBuffer())
  assert.equal(logged.length, 2)
  assert.equal(logged.join('').includes(secret), false)
})

test('a client disconnect aborts the upstream request and destroys its stream', async () => {
  const upstream = new PassThrough()
  upstream.write(line('first', timed('One two three')))
  let signal
  _setHttpClient(async (url, options) => { signal = options.signal; return { data: upstream } })
  const client = new AbortController()
  const response = await request(`/storybook/narration/${token()}`, { signal: client.signal })
  await response.body.getReader().read()
  const closed = new Promise((resolve) => upstream.once('close', resolve))
  client.abort()
  await closed
  assert.equal(signal.aborted, true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.notEqual(firestore.data('narration_timings/A')?.done, true)
})

test('timings are saved for the play and served only to its owner', async () => {
  _setHttpClient(async () => {
    const stream = new PassThrough()
    stream.write(line('mp3-', timed('[whispers] Hush, sa')))
    stream.end(line('bytes', timed('id the fox [sighs] .', 1.9)))
    return { data: stream }
  })
  const value = token()
  const url = `/storybook/narration/${value}`
  const before = await request(`${url}/timings`)
  assert.equal(before.status, 200)
  assert.equal(before.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await before.json(), { words: [], starts: [], done: false })

  assert.equal(await (await request(url)).text(), 'mp3-bytes')
  const expected = { words: ['Hush,', 'said', 'the', 'fox.'], starts: [1.1, 1.7, 2.2, 2.6], done: true }
  assert.deepEqual(await (await request(`${url}/timings`)).json(), expected)
  const saved = firestore.data('narration_timings/A')
  assert.equal(saved.userId, 'A')
  assert.equal(saved.playId, playIdFor(value))
  assert.equal(JSON.stringify(saved).includes(value), false)
  assert.deepEqual(firestore.paths().filter((path) => path.startsWith('narration_timings/')), ['narration_timings/A'])

  const other = await request(`${url}/timings`, { user: 'B' })
  assert.equal(other.status, 404)
  assert.deepEqual(await other.json(), { error: 'Narration not found' })
  assert.equal((await request('/storybook/narration/garbage/timings')).status, 404)

  // Another play of the page gets the words of the saved reading, never a live play's.
  assert.deepEqual(await (await request(`/storybook/narration/${token()}/timings`)).json(), expected)
  firestore.remove('story_recordings/story-a_1_voice-a')
  const stale = await request(`/storybook/narration/${token()}/timings`)
  assert.deepEqual(await stale.json(), { words: [], starts: [], done: false })
})

test('a failing timing store does not affect the audio', async (t) => {
  const logged = []
  t.mock.method(console, 'error', (...args) => logged.push(JSON.stringify(args)))
  _setTimingDb({ collection: () => ({ doc: () => ({ set: async () => { throw new Error('store-secret') } }) }) })
  _setHttpClient(async () => ({ data: audioFrom('mp3-bytes', timed('One two three')) }))
  const response = await request(`/storybook/narration/${token()}`)
  assert.equal(await response.text(), 'mp3-bytes')
  assert.equal(logged.length, 1)
  assert.equal(logged[0].includes('store-secret'), false)
})

test('a disconnect before the provider answers also aborts the request', async () => {
  let started
  const waiting = new Promise((resolve) => { started = resolve })
  let aborted
  const seen = new Promise((resolve) => { aborted = resolve })
  _setHttpClient((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted(); reject(new Error('canceled')) })
    started()
  }))
  const client = new AbortController()
  const pending = request(`/storybook/narration/${token()}`, { signal: client.signal }).catch(() => {})
  await waiting
  client.abort()
  await seen
  await pending
})

test('story narration tokens are redacted from access logs', () => {
  assert.equal(sanitizeLogUrl('/storybook/narration/opaque-secret'), '/storybook/narration/:token')
  assert.equal(sanitizeLogUrl('/Storybook/Narration/opaque-secret?x=1'), '/Storybook/Narration/:token?x=[redacted]')
  assert.equal(sanitizeLogUrl('/storybook/narration/opaque-secret/timings'), '/storybook/narration/:token/timings')
})
