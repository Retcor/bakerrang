// Story narration text. The narration model reads [bracketed] audio tags as
// performance directions, so only these may ever reach it from a saved story.
export const AUDIO_TAGS = [
  'whispers', 'shouting', 'excited', 'curious', 'sad', 'happy', 'angry', 'surprised',
  'mischievously', 'laughs', 'chuckles', 'sighs', 'crying', 'gasps', 'short pause', 'long pause'
]
export const NARRATION_MAX = 6000

const allowed = new Set(AUDIO_TAGS)

// One pass over the brackets (linear, and safe with nesting). `render` decides
// what replaces a simple [item]; a group containing other groups is always
// dropped whole, and unpaired bracket characters are removed.
const replaceBracketed = (text, render) => {
  const open = [{ text: '', nested: false }]
  for (const part of String(text || '').split(/([[\]])/)) {
    if (part === '[') {
      open.push({ text: '', nested: false })
    } else if (part === ']') {
      if (open.length === 1) continue
      const group = open.pop()
      const parent = open[open.length - 1]
      parent.nested = true
      parent.text += group.nested ? ' ' : render(group.text)
    } else {
      open[open.length - 1].text += part
    }
  }
  return open.map((group) => group.text).join('')
}

// Whitespace is collapsed first, so the second pattern only ever sees single spaces.
const collapse = (text) => text.replace(/\s+/g, ' ').trim()

export const sanitizeNarration = (text) => collapse(replaceBracketed(text, (item) => {
  const tag = collapse(item).toLowerCase()
  return allowed.has(tag) ? `[${tag}]` : ' '
}))

export const stripTags = (text) => collapse(replaceBracketed(text, () => ' '))
  .replace(/ (?=[.,!?;:…])/g, '')

// A page's text as shown to a reader, cleaned the same way the web app's
// cleanStoryText does it.
export const displayText = (reply) => stripTags(String(reply || '')
  .replace(/^\s*#{1,6}\s+/, '')
  .replace(/\*\*|__|\*|_/g, ''))

// Saved narration when there is one; older stories fall back to the displayed text.
export const speakableText = (page) => {
  const text = page?.narration
    ? sanitizeNarration(page.narration)
    : displayText(page?.reply)
  // A story of tags alone has nothing to read.
  return stripTags(text) ? text.slice(0, NARRATION_MAX) : ''
}
