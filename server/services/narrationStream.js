import { Transform } from 'node:stream'

const NEWLINE = 10
const MAX_LINE_BYTES = 8 * 1024 * 1024

// Reads ElevenLabs' newline-delimited `with-timestamps` response and passes on
// only the decoded audio. Lines are split on bytes and decoded whole, so a
// character cut in two by the network is never decoded in halves.
export class NarrationStream extends Transform {
  constructor ({ onAlignment = () => {}, onAudio = () => {}, onEnd = async () => {}, maxLineBytes = MAX_LINE_BYTES } = {}) {
    super()
    this.onAlignment = onAlignment
    this.onAudio = onAudio
    this.onEnd = onEnd
    this.maxLineBytes = maxLineBytes
    this.parts = []
    this.size = 0
  }

  _transform (chunk, encoding, callback) {
    try {
      let from = 0
      for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, from)) {
        this.hold(chunk.subarray(from, at))
        this.readLine()
        from = at + 1
      }
      this.hold(chunk.subarray(from))
      callback()
    } catch (error) {
      callback(error)
    }
  }

  // The response stays open until onEnd settles.
  _flush (callback) {
    try {
      this.readLine()
    } catch (error) {
      return callback(error)
    }
    Promise.resolve().then(this.onEnd).catch(() => {}).then(() => callback())
  }

  hold (piece) {
    this.size += piece.length
    if (this.size > this.maxLineBytes) throw new Error('Narration line too long')
    if (piece.length) this.parts.push(piece)
  }

  readLine () {
    const line = Buffer.concat(this.parts).toString('utf8').trim()
    this.parts = []
    this.size = 0
    if (!line) return

    let message
    try {
      message = JSON.parse(line)
    } catch {
      // The parser's own message would quote the line.
      throw new Error('Malformed narration line')
    }
    if (!message || typeof message !== 'object') throw new Error('Malformed narration line')

    if (typeof message.audio_base64 === 'string' && message.audio_base64) {
      const audio = Buffer.from(message.audio_base64, 'base64')
      this.onAudio(audio)
      this.push(audio)
    } else if (message.error || message.detail) {
      throw new Error('Narration provider reported an error')
    }
    // Timing only drives highlighting, so it must never cost the listener audio.
    try {
      this.onAlignment(message.alignment)
    } catch {}
  }
}
