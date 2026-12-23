import assert from 'node:assert/strict'
import test, { after, afterEach, before } from 'node:test'
import express from 'express'
import { IMAGE_STYLES } from '../domain/imageStyles.js'

process.env.CHAT_GPT_API_KEY ||= 'test-key'

const { _setOpenAI, image, picturePrompt, styledImage } = await import('../services/chatgptService.js')
const { default: chatgptRouter } = await import('../routes/chatgpt.js')

const app = express()
app.use(express.json())
app.use('/chat/gpt', chatgptRouter)
let server

before(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
})
after(async () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))
afterEach(() => _setOpenAI())

const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/chat/gpt/image`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
})

const provider = (generate = async () => ({ created: 123, data: [{ b64_json: 'generated-image-base64' }] })) => {
  const chatRequests = []
  const imageRequests = []
  _setOpenAI({
    chat: {
      completions: {
        create: async request => {
          chatRequests.push(request)
          return { choices: [{ message: { content: 'A safe illustrated fox prompt' } }] }
        }
      }
    },
    images: {
      generate: async request => {
        imageRequests.push(request)
        return generate(request)
      }
    }
  })
  return { chatRequests, imageRequests }
}

const settings = { model: 'gpt-image-2.6-flare', quality: 'low', output_format: 'jpeg', output_compression: 90, n: 1 }
const fox = { name: 'Fox', look: 'A small red fox in a blue scarf.' }

test('a request with story text only keeps the two-step flow and a square picture', async t => {
  t.mock.method(console, 'log', () => {})
  const { chatRequests, imageRequests } = provider()

  assert.equal(await image('A fox learns to share.'), 'generated-image-base64')
  const response = await post({ prompt: 'A fox learns to share.' })
  assert.equal(await response.text(), 'generated-image-base64')

  assert.equal(chatRequests.length, 2)
  const { messages, ...options } = chatRequests[1]
  assert.deepEqual(options, { model: 'gpt-6-luna', reasoning_effort: 'none' })
  assert.match(messages[0].content, /A fox learns to share\./)
  assert.deepEqual(imageRequests[1], { ...settings, prompt: 'A safe illustrated fox prompt', size: '1024x1024' })
})

test('the picture prompt combines style, scene and character sheet', () => {
  assert.equal(picturePrompt({ scene: 'Fox lights a lantern.', style: 'comic', characters: [fox, { name: 'Owl', look: 'A grey owl.' }] }), [
    `An illustration for a family storybook, drawn entirely as ${IMAGE_STYLES.comic}.`,
    'Scene: Fox lights a lantern.',
    'Characters, drawn exactly like this whenever they appear:',
    '- Fox: A small red fox in a blue scarf.',
    '- Owl: A grey owl.',
    'Gentle and safe for young children. No text, letters or signs. Fill the whole frame with no border.'
  ].join('\n'))
  assert.equal(picturePrompt({ scene: 'A quiet hill.', style: 'ink' }).includes('Characters'), false)
})

test('a styled request draws a portrait picture without a chat call or logged content', async t => {
  const logged = []
  t.mock.method(console, 'log', (...args) => logged.push(JSON.stringify(args)))
  const { chatRequests, imageRequests } = provider()

  const response = await post({ prompt: ' Secret lantern scene. ', style: 'clay', characters: [fox] })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'generated-image-base64')
  assert.equal(chatRequests.length, 0)
  assert.deepEqual(imageRequests, [{
    ...settings,
    size: '1024x1376',
    prompt: picturePrompt({ scene: 'Secret lantern scene.', style: 'clay', characters: [fox] })
  }])
  assert.equal(/secret|red fox/i.test(logged.join('')), false)

  assert.equal((await post({ prompt: 'Scene.', style: 'clay' })).status, 200)
})

test('styled requests validate style and characters before calling the provider', async t => {
  t.mock.method(console, 'log', () => {})
  const { chatRequests, imageRequests } = provider()
  const cases = [
    [{ style: 'oil' }, 'style'],
    [{ style: null }, 'style'],
    [{ characters: [fox] }, 'style'],
    [{ style: 'ink', characters: 'Fox' }, 'characters'],
    [{ style: 'ink', characters: null }, 'characters'],
    [{ style: 'ink', characters: Array(5).fill(fox) }, 'characters'],
    [{ style: 'ink', characters: [{ name: 'n'.repeat(81), look: 'x' }] }, 'characters'],
    [{ style: 'ink', characters: [{ name: 'Fox', look: 'l'.repeat(401) }] }, 'characters']
  ]
  for (const [extra, field] of cases) {
    const response = await post({ prompt: 'Scene.', ...extra })
    assert.equal(response.status, 400, JSON.stringify(extra))
    assert.deepEqual(await response.json(), { error: 'Invalid image request', field })
  }
  assert.equal(chatRequests.length + imageRequests.length, 0)
})

test('a provider failure is an empty picture and logs no content', async t => {
  const logged = []
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', (...args) => logged.push(JSON.stringify(args)))
  provider(async () => { throw Object.assign(new Error('secret scene rejected'), { status: 400 }) })
  assert.equal(await styledImage({ scene: 'secret scene', style: 'ink', characters: [] }), '')
  const response = await post({ prompt: 'secret scene', style: 'ink' })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '')
  assert.equal(logged.join('').includes('secret'), false)

  provider(async () => ({}))
  assert.equal(await styledImage({ scene: 'x', style: 'ink', characters: [] }), '')
})
