// Also drops [audio tags]: the server already strips them from `reply`, and this
// keeps one from ever being shown.
export const cleanStoryText = (text) => String(text || '')
  .replace(/^\s*#{1,6}\s+/, '')
  .replace(/\*\*|__|\*|_/g, '')
  .replace(/\[[^[\]]*\]/g, '')
  .replace(/[ \t]+/g, ' ')
  .replace(/ (?=[.,!?;:…])/g, '')
  .trim()

export const deriveTitle = (idea) => {
  const normalized = String(idea || '').trim().replace(/\s+/g, ' ')
  if (!normalized) return 'Untitled story'
  const capitalized = normalized[0].toUpperCase() + normalized.slice(1)
  if (capitalized.length <= 80) return capitalized
  const slice = capitalized.slice(0, 80)
  const boundary = slice.lastIndexOf(' ')
  return (boundary > 0 ? slice.slice(0, boundary) : slice).trim()
}
