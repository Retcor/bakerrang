// Turns the chosen sounds into what can be made and played. An effect is timed by
// the position of its first word among the page's displayed words.
const TEXT_MAX = 200
const PER_PAGE = 3
const IN_TOTAL = 12
const BACKGROUNDS = 3
const STRENGTHS = ['soft', 'normal', 'loud']

const clean = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX).trim() : ''
const plain = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// Words with their positions, skipping those that are punctuation alone.
const words = (text) => String(text || '').split(/\s+/)
  .map((word, index) => ({ word: plain(word), index }))
  .filter((entry) => entry.word)

const positionOf = (phrase, pageText) => {
  const wanted = words(phrase)
  if (!wanted.length) return null
  const page = words(pageText)
  const at = page.findIndex((_, start) => wanted.every((entry, offset) => page[start + offset]?.word === entry.word))
  return at === -1 ? null : page[at].index
}

const length = (seconds) => Number.isFinite(seconds) ? Math.round(Math.min(4, Math.max(0.5, seconds)) * 10) / 10 : 2

// A page has one background: the first to claim it.
const backgroundsOn = (chosen, pageCount) => {
  const claimed = new Set()
  const backgrounds = []
  for (const background of Array.isArray(chosen) ? chosen : []) {
    if (backgrounds.length === BACKGROUNDS) break
    const sound = clean(background?.sound)
    const listed = Array.isArray(background?.pages) ? background.pages : []
    const pages = [...new Set(listed)]
      .filter((page) => Number.isInteger(page) && page >= 1 && page <= pageCount && !claimed.has(page))
      .sort((left, right) => left - right)
    if (!sound || !pages.length) continue
    for (const page of pages) claimed.add(page)
    backgrounds.push({ pages, sound })
  }
  return backgrounds
}

export const sanitizeSounds = (chosen, pageTexts) => {
  const effects = []
  for (const effect of Array.isArray(chosen?.effects) ? chosen.effects : []) {
    if (effects.length === IN_TOTAL) break
    const page = effect?.page
    const sound = clean(effect?.sound)
    if (!sound || !Number.isInteger(page) || !pageTexts[page - 1]) continue
    const word = positionOf(effect.at, pageTexts[page - 1])
    const onPage = effects.filter((other) => other.page === page)
    if (word === null || onPage.length === PER_PAGE || onPage.some((other) => other.word === word)) continue
    const strength = STRENGTHS.includes(effect.strength) ? effect.strength : 'normal'
    effects.push({ page, word, sound, seconds: length(effect.seconds), strength })
  }
  effects.sort((left, right) => left.page - right.page || left.word - right.word)
  return { backgrounds: backgroundsOn(chosen?.backgrounds, pageTexts.length), effects }
}
