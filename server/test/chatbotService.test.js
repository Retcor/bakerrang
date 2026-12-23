import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'

process.env.CHAT_GPT_API_KEY ||= 'test-key'

const { _setDb, _setOpenAI, askChatbot } = await import('../services/chatbotService.js')

afterEach(() => { _setOpenAI(); _setDb() })

test('the chatbot embeds the question and answers from the found chunks without reasoning', async () => {
  const embeddings = []
  const chats = []
  _setDb({ collection: () => ({ findNearest: () => ({ get: async () => ({ docs: [{ data: () => ({ content: 'Dan writes software.' }) }] }) }) }) })
  _setOpenAI({
    embeddings: { create: async (request) => { embeddings.push(request); return { data: [{ embedding: [1, 0] }] } } },
    chat: { completions: { create: async (request) => { chats.push(request); return { choices: [{ message: { content: 'I do.' } }] } } } }
  })

  assert.equal(await askChatbot('What do you do?'), 'I do.')
  assert.deepEqual(embeddings, [{ model: 'text-embedding-3-small', input: 'What do you do?' }])
  const { messages, ...options } = chats[0]
  assert.deepEqual(options, { model: 'gpt-6-luna', reasoning_effort: 'none' })
  assert.match(messages[0].content, /Dan writes software\./)
  assert.deepEqual(messages.at(-1), { role: 'user', content: 'What do you do?' })
})
