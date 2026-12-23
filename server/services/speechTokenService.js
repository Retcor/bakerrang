import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const TOKEN_VERSION = 1
const TOKEN_TTL_MS = 5 * 60 * 1000
const AAD = Buffer.from('speech-token-v1')
const STORY_AAD = Buffer.from('story-speech-token-v1')
const SALT = Buffer.from('bakerrang-speech-token')
const INFO = Buffer.from('v1')

const getKey = () => Buffer.from(hkdfSync('sha256', Buffer.from(process.env.SESSION_SECRET || ''), SALT, INFO, 32))

const seal = (aad, claims, now) => {
  const expiresAt = now + TOKEN_TTL_MS
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv)
  cipher.setAAD(aad)
  const plaintext = Buffer.from(JSON.stringify({ v: TOKEN_VERSION, ...claims, exp: expiresAt }))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    token: Buffer.concat([iv, ciphertext, tag]).toString('base64url'),
    expiresAt: new Date(expiresAt).toISOString()
  }
}

const open = (aad, token, userId, now) => {
  try {
    const bytes = Buffer.from(String(token || ''), 'base64url')
    if (bytes.length < 29) return null
    const iv = bytes.subarray(0, 12)
    const tag = bytes.subarray(bytes.length - 16)
    const ciphertext = bytes.subarray(12, bytes.length - 16)
    const decipher = createDecipheriv('aes-256-gcm', getKey(), iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const payload = JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'))
    if (payload?.v !== TOKEN_VERSION || payload.uid !== userId || payload.exp <= now) return null
    return payload
  } catch {
    return null
  }
}

export const createSpeechToken = ({ userId, voiceId, text, now = Date.now() }) =>
  seal(AAD, { uid: userId, vid: voiceId, t: text }, now)

export const readSpeechToken = (token, { userId, now = Date.now() }) => {
  const payload = open(AAD, token, userId, now)
  if (typeof payload?.vid !== 'string' || typeof payload.t !== 'string') return null
  return payload
}

// Story tokens name a saved page rather than carrying text. Their own AAD keeps
// either kind from being accepted where the other is expected.
export const createStorySpeechToken = ({ userId, voiceId, storyId, page, now = Date.now() }) =>
  seal(STORY_AAD, { uid: userId, vid: voiceId, sid: storyId, p: page }, now)

export const readStorySpeechToken = (token, { userId, now = Date.now() }) => {
  const payload = open(STORY_AAD, token, userId, now)
  if (typeof payload?.vid !== 'string' || typeof payload.sid !== 'string' || !Number.isInteger(payload.p)) return null
  return payload
}

export { TOKEN_TTL_MS }
