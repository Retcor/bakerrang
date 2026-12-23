import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import { sanitizeNarration, stripTags } from '../domain/narration.js'
import { createWordTracker } from '../domain/narrationWords.js'
import { NarrationStream } from '../services/narrationStream.js'
import { _setDb, createTimingRecorder } from '../services/narrationTimingService.js'

afterEach(() => _setDb())

const message = (audio, extra = {}) => JSON.stringify({ audio_base64: Buffer.from(audio).toString('base64'), alignment: null, ...extra })

const run = async (chunks, options = {}) => {
  const alignments = []
  const stream = new NarrationStream({ onAlignment: (value) => alignments.push(value), ...options })
  const audio = []
  const finished = new Promise((resolve, reject) => {
    stream.on('data', (data) => audio.push(data))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  for (const chunk of chunks) stream.write(chunk)
  stream.end()
  await finished
  return { audio: Buffer.concat(audio).toString(), alignments }
}

test('audio is decoded per line however the response is split', async () => {
  const alignment = { characters: ['é', '…'], character_start_times_seconds: [0, 1] }
  const body = Buffer.from(`${message('a', { alignment })}\n${message('bc')}\r\n\n${message('def', { alignment })}`)
  for (const size of [1, 2, 3, 7, body.length]) {
    const chunks = []
    for (let at = 0; at < body.length; at += size) chunks.push(body.subarray(at, at + size))
    const result = await run(chunks)
    assert.equal(result.audio, 'abcdef', `chunk size ${size}`)
    assert.deepEqual(result.alignments, [alignment, null, alignment])
  }
})

test('bad alignment handling never breaks audio', async () => {
  const result = await run([`${message('a', { alignment: 'nonsense' })}\n${message('b')}\n`], { onAlignment: () => { throw new Error('boom') } })
  assert.equal(result.audio, 'ab')
  assert.equal((await run([message('a')], { onEnd: async () => { throw new Error('boom') } })).audio, 'a')
})

test('unreadable and error lines fail the stream without quoting them', async () => {
  for (const line of ['not-json secret', 'null', '{"error":"secret"}', '{"detail":{"message":"secret"}}']) {
    await assert.rejects(run([`${line}\n`]), (error) => !error.message.includes('secret'))
    await assert.rejects(run([line]))
  }
  await assert.rejects(run(['x'.repeat(20), 'x'.repeat(20)], { maxLineBytes: 32 }), /too long/)
})

const feed = (text, size = text.length) => {
  const tracker = createWordTracker()
  const characters = [...text]
  const words = []
  for (let at = 0; at < characters.length; at += size) {
    const part = characters.slice(at, at + size)
    words.push(...tracker.push(part, part.map((character, index) => at + index)))
  }
  return [...words, ...tracker.flush()]
}

// The web app's cleanStoryText(reply).split(/\s+/), where reply is stripTags(narration).
const displayed = (text) => stripTags(sanitizeNarration(text))
  .replace(/\*\*|__|\*|_/g, '').replace(/\[[^[\]]*\]/g, '').replace(/[ \t]+/g, ' ')
  .replace(/ (?=[.,!?;:…])/g, '').trim().split(/\s+/).filter(Boolean)

test('words match the displayed text however the characters arrive', () => {
  const texts = [
    '[whispers] Hush, said the fox.',
    'hello [sighs] , then [long pause] ... gone [laughs] !',
    '“Who’s there?” she asked. ‘Me,’ said Tom — quietly.',
    '**Once** _upon_ a * time * , the end *.',
    'word[sighs]next [happy][excited] again',
    '[sad] ... And so it goes : on ; and on … [chuckles]',
    'A fox 🦊 ran.'
  ]
  for (const text of texts) {
    for (const size of [1, 3, 1000]) {
      assert.deepEqual(feed(sanitizeNarration(text), size).map((item) => item.word), displayed(text), `${text} / ${size}`)
    }
  }
})

test('a word starts at its first visible character and is held until it is complete', () => {
  assert.deepEqual(feed('[sad] *Hi* [sighs] , you'), [{ word: 'Hi,', start: 7 }, { word: 'you', start: 21 }])
  const tracker = createWordTracker()
  const push = (text) => tracker.push([...text], [...text].map(() => 0)).map((item) => item.word)
  assert.deepEqual(push('hel'), [])
  assert.deepEqual(push('lo '), [])
  assert.deepEqual(push('[sighs] '), [])
  assert.deepEqual(push(', t'), ['hello,'])
  assert.deepEqual(tracker.flush().map((item) => item.word), ['t'])
  assert.deepEqual(tracker.flush(), [])
})

const alignment = (text) => ({ characters: [...text], character_start_times_seconds: [...text].map((character, index) => index / 3) })
const tick = () => new Promise((resolve) => setImmediate(resolve))

const slowDb = () => {
  const writes = []
  const pending = []
  _setDb({ collection: () => ({ doc: () => ({ set: (value) => new Promise((resolve) => { writes.push(value); pending.push(resolve) }) }) }) })
  return { writes, release: async () => { pending.shift()(); await tick() } }
}

test('writes are coalesced to one in flight and end with the whole state', async () => {
  const db = slowDb()
  const recorder = createTimingRecorder('A', 'play')
  recorder.add(alignment('one two '))
  recorder.add(alignment('three '))
  await tick()
  assert.equal(db.writes.length, 1)
  recorder.add(alignment('four '))
  recorder.add(alignment('five '))
  assert.equal(db.writes.length, 1)

  let finished = false
  const finishing = recorder.finish().then(() => { finished = true })
  await db.release()
  assert.equal(db.writes.length, 2)
  assert.equal(finished, false)
  await db.release()
  await finishing
  assert.equal(db.writes.length, 2)
  const { updatedAt, ...last } = db.writes[1]
  assert.deepEqual(last, { userId: 'A', playId: 'play', words: ['one', 'two', 'three', 'four', 'five'], starts: [0, 1.333, 0, 0, 0], done: true })
})

test('finishing does not wait long for a stuck write', async () => {
  slowDb()
  const recorder = createTimingRecorder('A', 'play', { finishWaitMs: 20 })
  recorder.add(alignment('one two'))
  await recorder.finish()
})

test('nothing more is written after an abort, and never done', async () => {
  const db = slowDb()
  const recorder = createTimingRecorder('A', 'play')
  recorder.add(alignment('one two '))
  await tick()
  recorder.add(alignment('three four '))
  recorder.abort()
  await recorder.finish()
  recorder.add(alignment('five six '))
  await db.release()
  assert.equal(db.writes.length, 1)
  assert.equal(db.writes[0].done, false)
})

test('timing stops at unusable alignment', async () => {
  const db = slowDb()
  const recorder = createTimingRecorder('A', 'play', { finishWaitMs: 0 })
  recorder.add(null)
  recorder.add(alignment('one two thr'))
  recorder.add({ characters: ['e'], character_start_times_seconds: ['x'] })
  recorder.add(alignment('four five'))
  await recorder.finish()
  await db.release()
  assert.deepEqual(db.writes.at(-1).words, ['one', 'two'])
  assert.equal(db.writes.at(-1).done, true)
})
