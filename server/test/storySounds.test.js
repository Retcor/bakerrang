import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import express from 'express'
import { _setAccessDb } from '../client/firestoreClient.js'
import { sanitizeSounds } from '../domain/storySounds.js'
import { isAuthenticated } from '../routes/auth.js'
import sharedRouter from '../routes/sharedStories.js'
import storybookRouter from '../routes/storybook.js'
import { _setOpenAI, chooseSounds } from '../services/chatgptService.js'
import { _setDb as _setTimingDb } from '../services/narrationTimingService.js'
import { AUDIO_MAX_BYTES } from '../services/storyRecordingService.js'
import { _setDb as _setStoryDb } from '../services/storybookService.js'
import { _setDb as _setShareDb } from '../services/storyShareService.js'
import { _setDb as _setSoundDb, makeSounds } from '../services/storySoundService.js'
import { _setDb as _setVoiceDb, _setHttpClient, deleteVoice, generateSound } from '../services/textToSpeechService.js'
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
let speech
let sounds
let chats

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
const spoken = () => streamOf(line('0123456789', timed('Thunder rolled. The dog barked!')))

// `speak` answers narration requests and `sound` sound requests.
const providers = ({ speak = spoken, sound = (data) => ({ data: Buffer.from(`sound:${data.text}`) }) } = {}) => {
  speech = []
  sounds = []
  _setHttpClient(async (url, options) => {
    // Voice management passes one object; narration and sounds pass an address first.
    if (typeof url !== 'string') return { data: {} }
    if (url.includes('/v1/sound-generation')) {
      sounds.push({ url, options })
      return sound(options.data, options)
    }
    speech.push({ url, options })
    return speak(url, options)
  })
}

const RAIN = 'soft steady rain on a roof'
const rainOn = (pages, sound = RAIN) => ({ pages, place: 'the attic', sound })
const chosen = {
  backgrounds: [rainOn([1, 2])],
  effects: [
    { page: 1, at: 'dog barked', sound: 'a dog barking', seconds: 2, strength: 'normal' },
    { page: 1, at: 'Thunder', sound: 'thunder rumbling', seconds: 3, strength: 'loud' }
  ]
}
const chooser = (answer = chosen, finishReason = 'stop') => {
  chats = []
  _setOpenAI({
    chat: {
      completions: {
        create: async (body, options) => {
          chats.push({ body, options })
          return { choices: [{ finish_reason: finishReason, message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }] }
        }
      }
    }
  })
}

const PAGE = 'Thunder rolled. The dog barked!'
const page = (text = PAGE) => ({ reply: text, narration: `[excited] ${text}`, image: null })
const stored = (id, userId, pages = [page(), page('The end.')]) => ({
  id, userId, title: 'Storm', prompt: 'storm', createdAt: '2026-12-01T00:00:00.000Z', thumbnail: null, pages
})

beforeEach(() => {
  firestore = new FakeDb()
  for (const set of [_setStoryDb, _setShareDb, _setVoiceDb, _setAccessDb, _setTimingDb, _setSoundDb]) set(firestore)
  firestore.seed('voices/voice-a', { id: 'voice-a', userId: 'A' })
  firestore.seed('voices/voice-a2', { id: 'voice-a2', userId: 'A' })
  firestore.seed('voices/voice-b', { id: 'voice-b', userId: 'B' })
  firestore.seed('storybooks/story-a', stored('story-a', 'A'))
  providers()
  chooser()
})
afterEach(() => {
  for (const set of [_setStoryDb, _setShareDb, _setVoiceDb, _setAccessDb, _setTimingDb, _setSoundDb]) set()
  _setHttpClient()
  _setOpenAI()
})

const request = (path, { user, body, headers = {}, ...options } = {}) => fetch(`${baseUrl}${path}`, {
  ...options,
  headers: { ...headers, ...(user ? { 'x-test-user': user } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined
})
const owner = (method, path, body, user = 'A') => request(`/storybook${path}`, { method, body, user })
const mint = async (voiceId = 'voice-a', number = 1) => (await (await owner('POST', '/story-a/narration-tokens', { voiceId, page: number })).json()).url
const listen = async (voiceId, number) => (await owner('GET', (await mint(voiceId, number)).slice('/storybook'.length))).text()
const recordings = () => firestore.paths().filter((path) => path.startsWith('story_recordings/')).sort()
const WORDS = ['Thunder', 'rolled.', 'The', 'dog', 'barked!']

test('a complete listen is saved and replayed without the provider, in ranges and with timings', async () => {
  const before = firestore.data('storybooks/story-a')
  assert.equal(await listen(), '0123456789')
  assert.deepEqual(recordings(), ['story_recordings/story-a_1_voice-a'])
  assert.deepEqual(firestore.data('story_recordings/story-a_1_voice-a').words, WORDS)
  // Listening never touches sharing.
  assert.deepEqual(firestore.data('storybooks/story-a'), before)

  const url = await mint()
  const path = url.slice('/storybook'.length)
  const whole = await owner('GET', path)
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  assert.equal(whole.headers.get('cache-control'), 'no-store')
  assert.equal(await whole.text(), '0123456789')
  const part = await request(url, { user: 'A', headers: { range: 'bytes=2-4' } })
  assert.equal(part.status, 206)
  assert.equal(await part.text(), '234')
  const timings = await (await owner('GET', `${path}/timings`)).json()
  assert.deepEqual([timings.words, timings.done], [WORDS, true])
  assert.equal(speech.length, 1)
})

test('switching between two voices costs two readings', async () => {
  for (const voice of ['voice-a', 'voice-a2', 'voice-a', 'voice-a2']) await listen(voice)
  assert.equal(speech.length, 2)
  assert.equal(recordings().length, 2)
})

test('a reading saved before there was one per voice is still used', async () => {
  await listen()
  const saved = firestore.data('story_recordings/story-a_1_voice-a')
  firestore.remove('story_recordings/story-a_1_voice-a')
  firestore.seed('story_recordings/story-a_1', saved)
  assert.equal(await listen(), '0123456789')
  assert.equal(speech.length, 1)
  // It is not offered in another voice.
  await listen('voice-a2')
  assert.equal(speech.length, 2)
})

test('a failed or oversized stream is played as far as it goes but never saved', async (t) => {
  t.mock.method(console, 'error', () => {})
  providers({ speak: () => streamOf(`${line('abc')}{"error":"no"}\n`) })
  await assert.rejects(listen())
  providers({ speak: () => streamOf(line(Buffer.alloc(AUDIO_MAX_BYTES + 1, 'a'))) })
  assert.equal((await listen()).length, AUDIO_MAX_BYTES + 1)
  assert.deepEqual(recordings(), [])
})

test('a listener who leaves saves nothing', async () => {
  const stream = new PassThrough()
  stream.write(line('first'))
  providers({ speak: () => ({ data: stream }) })
  const client = new AbortController()
  const response = await request(await mint(), { user: 'A', signal: client.signal })
  await response.body.getReader().read()
  const closed = new Promise((resolve) => stream.once('close', resolve))
  client.abort()
  await closed
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(recordings(), [])
})

test('a failed save is logged without content and does not harm playback', async (t) => {
  const logged = []
  t.mock.method(console, 'error', (...args) => logged.push(JSON.stringify(args)))
  firestore.beforeTransactionSet = () => { throw new Error(PAGE) }
  assert.equal(await listen(), '0123456789')
  assert.equal(logged.length, 1)
  assert.match(logged[0], /story-recording-save/)
  assert.equal(logged[0].includes('Thunder'), false)
})

test('words changed or a voice or story deleted during a listen save nothing', async (t) => {
  t.mock.method(console, 'error', () => {})
  const changes = [
    () => firestore.seed('storybooks/story-a', stored('story-a', 'A', [page('Other words.')])),
    () => firestore.remove('voices/voice-a'),
    () => firestore.remove('storybooks/story-a')
  ]
  for (const change of changes) {
    firestore.seed('voices/voice-a', { id: 'voice-a', userId: 'A' })
    firestore.seed('storybooks/story-a', stored('story-a', 'A'))
    providers({ speak: () => { change(); return spoken() } })
    assert.equal(await listen(), '0123456789')
    assert.deepEqual(recordings(), [])
  }
})

test('a saved reading of old words is read afresh', async () => {
  await listen()
  firestore.seed('storybooks/story-a', stored('story-a', 'A', [page('Other words.')]))
  await listen()
  assert.equal(speech.length, 2)
})

test('sharing reuses a listened page', async () => {
  await listen('voice-a', 1)
  await listen('voice-a', 2)
  await owner('POST', '/story-a/share')
  for (const number of [1, 2]) {
    assert.deepEqual(await (await owner('POST', '/story-a/share/recordings', { page: number, voiceId: 'voice-a' })).json(), { recorded: false })
  }
  assert.equal((await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })).status, 200)
  assert.equal(speech.length, 2)
})

test('the bitrate follows the length of the text', async () => {
  for (const [size, format] of [[700, '96'], [701, '64'], [1200, '64'], [1201, '32']]) {
    const text = 'x'.repeat(size)
    firestore.seed('storybooks/story-a', stored('story-a', 'A', [{ reply: text, image: null }]))
    await listen()
    assert.match(speech.at(-1).url, new RegExp(`output_format=mp3_44100_${format}$`), String(size))
  }
})

test('choosing sounds sends the pages as data and rejects unusable replies', async (t) => {
  const logged = []
  t.mock.method(console, 'log', (...args) => logged.push(JSON.stringify(args)))
  assert.deepEqual(await chooseSounds([PAGE, 'The end.']), chosen)
  const { messages, response_format: format, ...options } = chats[0].body
  assert.deepEqual(options, { model: 'gpt-6-luna', reasoning_effort: 'low' })
  assert.equal(format.json_schema.strict, true)
  assert.deepEqual(Object.keys(format.json_schema.schema.properties), ['backgrounds', 'effects'])
  assert.deepEqual(format.json_schema.schema.properties.backgrounds.items.required, ['pages', 'place', 'sound'])
  assert.deepEqual(format.json_schema.schema.properties.effects.items.required, ['page', 'at', 'sound', 'seconds', 'strength'])
  assert.deepEqual(format.json_schema.schema.properties.effects.items.properties.strength.enum, ['soft', 'normal', 'loud'])
  assert.match(messages[0].content, /^You are the sound designer for a family audiobook/)
  assert.equal(messages[1].content, JSON.stringify([PAGE, 'The end.']))
  assert.equal(logged.join('').includes('Thunder'), false)
  for (const [answer, finish] of [['not json'], ['null'], ['{}'], [{ effects: [] }], [{ backgrounds: [] }], [chosen, 'length']]) {
    chooser(answer, finish)
    await assert.rejects(chooseSounds([PAGE]), { code: 'INVALID_OUTPUT' })
  }
  assert.match(readFileSync(new URL('../services/chatgptService.js', import.meta.url), 'utf8'), /\nSounds: On every page/)
})

const effect = (at, extra = {}) => ({ page: 1, at, sound: 'a sound', seconds: 2, strength: 'soft', ...extra })

test('effects are placed on the displayed words', () => {
  const texts = ['“Splash!” — went the Frog’s pond; the frog’s pond rang.', 'Éclair fell.']
  const place = (at, extra) => sanitizeSounds({ effects: [effect(at, extra)] }, texts).effects[0]?.word
  assert.equal(place('splash'), 0)
  assert.equal(place('went the'), 2)
  assert.equal(place('"Splash" went'), 0)
  assert.equal(place("frog's pond"), 4)
  assert.equal(place('éclair', { page: 2 }), 0)
  for (const at of ['rog', 'pond frog’s', 'splash the', '—', '', null]) assert.equal(place(at), undefined, String(at))
  for (const page of [0, 3, 1.5, '1']) assert.equal(place('splash', { page }), undefined, String(page))
  assert.equal(place('splash', { sound: '  ' }), undefined)
})

test('effects are capped, clamped, deduplicated and ordered', () => {
  const texts = Array.from({ length: 6 }, () => 'one two three four five')
  const many = texts.flatMap((text, index) => ['three', 'one', 'one', 'two', 'four'].map((at) => effect(at, { page: index + 1 })))
  const result = sanitizeSounds({ effects: many }, texts)
  assert.equal(result.effects.length, 12)
  assert.deepEqual(result.effects.slice(0, 4).map(({ page, word }) => [page, word]), [[1, 0], [1, 1], [1, 2], [2, 0]])

  const odd = [['one', 0.1, 0.5], ['two', 9, 4], ['three', 1.26, 1.3], ['four', NaN, 2]]
  for (const [at, seconds, expected] of odd) {
    assert.equal(sanitizeSounds({ effects: [effect(at, { seconds })] }, texts).effects[0].seconds, expected)
  }
  const [only] = sanitizeSounds({ effects: [effect('one', { strength: 'huge', sound: 's'.repeat(300) })] }, texts).effects
  assert.deepEqual([only.strength, only.sound.length], ['normal', 200])
  assert.deepEqual(sanitizeSounds(null, texts), { backgrounds: [], effects: [] })
})

test('backgrounds keep real pages, one to a page, and at most three', () => {
  const texts = ['one', 'two', 'three', 'four', 'five']
  const clean = (backgrounds) => sanitizeSounds({ backgrounds, effects: [] }, texts).backgrounds
  assert.deepEqual(clean([
    rainOn([2, 1, 2, 0, 6, 1.5, '3'], ' soft   rain '),
    rainOn([3], '  '),
    rainOn([1, 2], 'all taken'),
    rainOn([], 'nowhere'),
    { sound: 'no pages' },
    rainOn([3, 2], 'w'.repeat(300)),
    rainOn([4], 'crickets'),
    rainOn([5], 'one too many')
  ]), [
    { pages: [1, 2], sound: 'soft rain' },
    { pages: [3], sound: 'w'.repeat(200) },
    { pages: [4], sound: 'crickets' }
  ])
  for (const none of [[], undefined, 'rain', [null]]) assert.deepEqual(clean(none), [])
})

const read = async (method = 'GET', body) => (await owner(method, '/story-a/sounds', body)).json()
const text64 = (value) => Buffer.from(value, 'base64').toString()

test('sounds are made once, with the backgrounds first, and remade only when asked', async (t) => {
  t.mock.method(console, 'log', () => {})
  assert.deepEqual(await read(), { sounds: null })
  const made = (await read('POST', {})).sounds
  assert.deepEqual(Object.keys(made), ['backgrounds', 'effects'])
  assert.deepEqual(made.backgrounds.map(({ pages, audio, ...rest }) => [pages, text64(audio), rest]), [
    [[1, 2], `sound:${RAIN}. No voices, no music.`, {}]
  ])
  assert.deepEqual(Object.keys(firestore.data('story_sounds/story-a').backgrounds[0]), ['pages', 'audio'])
  assert.deepEqual(made.effects.map(({ page, word, strength, audio }) => [page, word, strength, text64(audio)]), [
    [1, 0, 'loud', 'sound:thunder rumbling'],
    [1, 3, 'normal', 'sound:a dog barking']
  ])
  const { signal, headers, ...options } = sounds[0].options
  assert.equal(sounds[0].url, 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_96')
  assert.equal(headers['xi-api-key'], process.env.ELEVEN_LABS_API_KEY)
  assert.deepEqual(options, {
    method: 'POST',
    responseType: 'arraybuffer',
    timeout: 30000,
    data: { text: `${RAIN}. No voices, no music.`, duration_seconds: 10, loop: true, prompt_influence: 0.5, model_id: 'eleven_text_to_sound_v3' }
  })
  assert.deepEqual(sounds.slice(1).map(({ options }) => [options.data.loop, options.data.duration_seconds]), [[false, 3], [false, 2]])

  assert.deepEqual(await read(), { sounds: made })
  assert.deepEqual(await read('POST', {}), { sounds: made })
  assert.deepEqual([chats.length, sounds.length], [1, 3])

  chooser({ backgrounds: [rainOn([2], 'wind')], effects: [] })
  const next = (await read('POST', { replace: true })).sounds
  assert.equal(text64(next.backgrounds[0].audio), 'sound:wind. No voices, no music.')
  assert.deepEqual(await read(), { sounds: next })

  // Changed words make them stale.
  firestore.seed('storybooks/story-a', stored('story-a', 'A', [page('Other words.')]))
  assert.deepEqual(await read(), { sounds: null })
})

test('sounds routes need sign-in, ownership and a sensible body', async (t) => {
  t.mock.method(console, 'log', () => {})
  for (const method of ['GET', 'POST']) {
    assert.equal((await request('/storybook/story-a/sounds', { method })).status, 401)
    assert.equal((await owner(method, '/story-a/sounds', undefined, 'B')).status, 404)
    assert.equal((await owner(method, '/missing/sounds')).status, 404)
  }
  assert.equal((await owner('POST', '/story-a/sounds', { replace: 'yes' })).status, 400)
  assert.equal(sounds.length + chats.length, 0)
  const response = await owner('GET', '/story-a/sounds')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const limited = await owner('POST', '/story-a/sounds', {})
  assert.equal(limited.headers.get('ratelimit-limit'), '30')
})

test('a story of quiet places is saved with effects alone', async (t) => {
  t.mock.method(console, 'log', () => {})
  chooser({ backgrounds: [], effects: chosen.effects })
  const made = (await read('POST', {})).sounds
  assert.deepEqual(made.backgrounds, [])
  assert.equal(made.effects.length, 2)
  assert.equal(sounds.some(({ options }) => options.data.loop), false)
  assert.deepEqual(await read(), { sounds: made })
})

test('unless every background is made nothing is saved and the old sounds stay', async (t) => {
  t.mock.method(console, 'log', () => {})
  const logged = []
  t.mock.method(console, 'error', (...args) => logged.push(JSON.stringify(args)))
  const failing = (data) => {
    if (data.text.startsWith('wind')) throw Object.assign(new Error(PAGE), { response: { status: 500 } })
    return { data: Buffer.from('x') }
  }
  const attempt = async (body) => {
    const response = await owner('POST', '/story-a/sounds', body)
    assert.equal(response.status, 502)
    assert.deepEqual(await response.json(), { error: 'Sounds could not be made' })
  }
  const twoPlaces = { backgrounds: [rainOn([1]), rainOn([2], 'wind')], effects: chosen.effects }
  chooser(twoPlaces)
  providers({ sound: failing })
  await attempt({})
  assert.equal(firestore.data('story_sounds/story-a'), undefined)
  // Nothing to make, and nothing made.
  chooser({ backgrounds: [], effects: [] })
  await attempt({})
  chooser({ backgrounds: [], effects: chosen.effects })
  providers({ sound: () => { throw new Error('no') } })
  await attempt({})
  chooser('not json')
  await attempt({})

  providers()
  chooser()
  const made = await read('POST', {})
  chooser(twoPlaces)
  providers({ sound: failing })
  await attempt({ replace: true })
  assert.deepEqual(await read(), made)
  assert.equal(logged.join('').includes('Thunder'), false)
})

test('a failed effect is left out, and effects that would not fit are too', async (t) => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  providers({
    sound: (data) => {
      if (data.text === 'thunder rumbling') throw new Error('no')
      return { data: Buffer.from('x') }
    }
  })
  assert.deepEqual((await read('POST', {})).sounds.effects.map((item) => item.word), [3])

  providers({ sound: (data) => ({ data: Buffer.alloc(data.text === 'thunder rumbling' ? 800 * 1024 : 200 * 1024) }) })
  assert.deepEqual((await read('POST', { replace: true })).sounds.effects.map((item) => item.word), [3])
})

test('at most three sounds are asked for at once', async (t) => {
  t.mock.method(console, 'log', () => {})
  firestore.seed('storybooks/story-a', stored('story-a', 'A', [page('one two three'), page('one two three')]))
  chooser({ backgrounds: [rainOn([1, 2])], effects: [1, 2].flatMap((number) => ['one', 'two', 'three'].map((at) => effect(at, { page: number }))) })
  let inFlight = 0
  let most = 0
  providers({
    sound: async () => {
      most = Math.max(most, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      return { data: Buffer.from('x') }
    }
  })
  assert.equal((await read('POST', {})).sounds.effects.length, 6)
  assert.deepEqual([most, sounds.length], [3, 7])
})

test('a busy provider is asked once more, and only when busy', async () => {
  let status = 429
  let count = 0
  _setHttpClient(async () => {
    count += 1
    if (count === 1) throw Object.assign(new Error('busy'), { response: { status } })
    return { data: Buffer.from('ok') }
  })
  assert.equal((await generateSound({ text: 'a', seconds: 1, loop: false })).toString(), 'ok')
  assert.equal(count, 2)
  status = 500
  count = 0
  await assert.rejects(generateSound({ text: 'a', seconds: 1, loop: false }))
  assert.equal(count, 1)
  status = 429
  count = 0
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(generateSound({ text: 'a', seconds: 1, loop: false, signal: controller.signal }))
  assert.equal(count, 1)
})

test('leaving while sounds are made stops them and saves nothing', async (t) => {
  t.mock.method(console, 'log', () => {})
  const controller = new AbortController()
  providers({ sound: (data, { signal }) => { controller.abort(); signal.throwIfAborted() } })
  await assert.rejects(makeSounds('A', 'story-a', { signal: controller.signal }))
  assert.equal(firestore.data('story_sounds/story-a'), undefined)

  const client = new AbortController()
  let upstream
  let stopped
  const reached = new Promise((resolve) => { stopped = resolve })
  providers({
    sound: (data, { signal }) => new Promise((resolve, reject) => {
      upstream = signal
      signal.addEventListener('abort', () => {
        reject(new Error('canceled'))
        stopped()
      })
      client.abort()
    })
  })
  await assert.rejects(request('/storybook/story-a/sounds', { method: 'POST', user: 'A', body: {}, signal: client.signal }))
  await reached
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(upstream.aborted, true)
  assert.equal(firestore.data('story_sounds/story-a'), undefined)
})

test('a save that lands first is kept', async (t) => {
  t.mock.method(console, 'log', () => {})
  await read('POST', {})
  const first = firestore.data('story_sounds/story-a')
  firestore.remove('story_sounds/story-a')
  providers({ sound: () => { firestore.seed('story_sounds/story-a', first); return { data: Buffer.from('second') } } })
  assert.equal(text64((await read('POST', {})).sounds.backgrounds[0].audio), `sound:${RAIN}. No voices, no music.`)
})

test('sounds stored with one ambience play on every page, for the owner and a visitor', async (t) => {
  t.mock.method(console, 'log', () => {})
  await read('POST', {})
  const { backgrounds, ...legacy } = firestore.data('story_sounds/story-a')
  legacy.ambience = Buffer.from('old rain')
  firestore.seed('story_sounds/story-a', legacy)
  providers()
  chooser()

  const expected = [{ pages: [1, 2], audio: Buffer.from('old rain').toString('base64') }]
  const mine = (await read()).sounds
  assert.deepEqual(Object.keys(mine), ['backgrounds', 'effects'])
  assert.deepEqual(mine.backgrounds, expected)
  assert.deepEqual(await read('POST', {}), { sounds: mine })

  const { shareId } = await (await owner('POST', '/story-a/share')).json()
  await listen('voice-a', 1)
  await listen('voice-a', 2)
  await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })
  speech = []
  assert.deepEqual(await (await request(`/shared/${shareId}/sounds`)).json(), mine)
  assert.equal(sounds.length + speech.length + chats.length, 0)
})

test('a shared story offers its sounds only while it can be read aloud, and never makes them', async (t) => {
  t.mock.method(console, 'log', () => {})
  const { shareId } = await (await owner('POST', '/story-a/share')).json()
  const story = async () => (await request(`/shared/${shareId}`)).json()
  const dead = async (path) => {
    const response = await request(path)
    assert.equal(response.status, 404, path)
    assert.deepEqual(await response.json(), { error: 'Not found' })
  }
  await read('POST', {})
  assert.equal((await story()).sounds, false)
  await dead(`/shared/${shareId}/sounds`)
  await listen('voice-a', 1)
  await listen('voice-a', 2)
  await owner('PATCH', '/story-a/share', { readAloud: true, voiceId: 'voice-a' })

  providers()
  chooser()
  assert.deepEqual(Object.keys(await story()), ['title', 'createdAt', 'readAloud', 'sounds', 'pages'])
  assert.equal((await story()).sounds, true)
  const response = await request(`/shared/${shareId}/sounds`)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-robots-tag'), 'noindex')
  const body = await response.json()
  assert.deepEqual(Object.keys(body), ['backgrounds', 'effects'])
  assert.deepEqual(Object.keys(body.backgrounds[0]), ['pages', 'audio'])
  assert.deepEqual(Object.keys(body.effects[0]), ['page', 'word', 'strength', 'audio'])

  firestore.remove('story_sounds/story-a')
  assert.equal((await story()).sounds, false)
  await dead(`/shared/${shareId}/sounds`)
  await dead(`/shared/${'z'.repeat(32)}/sounds`)
  assert.equal(sounds.length + speech.length + chats.length, 0)
})

test('deleting a voice leaves sounds; deleting the story removes them', async (t) => {
  t.mock.method(console, 'log', () => {})
  await read('POST', {})
  await listen()
  await deleteVoice('A', 'voice-a')
  assert.deepEqual(recordings(), [])
  assert.notEqual(firestore.data('story_sounds/story-a'), undefined)
  assert.equal((await owner('DELETE', '/story-a')).status, 200)
  assert.equal(firestore.data('story_sounds/story-a'), undefined)
})
