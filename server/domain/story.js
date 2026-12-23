// The parts of an illustrated story beyond its page text: title, character
// sheet and per-page scene. The limits apply to provider output, picture
// requests and saved stories alike.
import { stripTags } from './narration.js'

export const TITLE_MAX = 80
export const CHARACTERS_MAX = 4
export const CHARACTER_NAME_MAX = 80
export const CHARACTER_LOOK_MAX = 400
export const SCENE_MAX = 600

const collapse = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''

const QUOTES = { '"': '"', "'": "'", '“': '”', '‘': '’', '«': '»' }

export const sanitizeTitle = (value) => {
  if (typeof value !== 'string') return ''
  let title = collapse(stripTags(value).replace(/[*_`~]+/g, '').replace(/^\s*#+/, ''))
  // Only matching pairs, so a trailing apostrophe survives.
  while (title.length > 1 && QUOTES[title[0]] === title.at(-1)) title = title.slice(1, -1).trim()
  if (!/[\p{L}\p{N}]/u.test(title)) return ''
  if (title.length <= TITLE_MAX) return title
  const slice = title.slice(0, TITLE_MAX + 1)
  const boundary = slice.lastIndexOf(' ')
  return slice.slice(0, boundary > 0 ? boundary : TITLE_MAX).trim()
}

export const sanitizeScene = (value) => collapse(value).slice(0, SCENE_MAX).trim()

export const sanitizeCharacters = (value) => (Array.isArray(value) ? value : [])
  .map((character) => ({
    name: collapse(character?.name).slice(0, CHARACTER_NAME_MAX).trim(),
    look: collapse(character?.look).slice(0, CHARACTER_LOOK_MAX).trim()
  }))
  .filter((character) => character.name && character.look)
  .slice(0, CHARACTERS_MAX)

const isText = (value, max) => typeof value === 'string' && Boolean(value.trim()) && value.length <= max

export const isCharacterList = (value) => Array.isArray(value) && value.length <= CHARACTERS_MAX &&
  value.every((character) => isText(character?.name, CHARACTER_NAME_MAX) && isText(character?.look, CHARACTER_LOOK_MAX))
