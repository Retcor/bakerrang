// Picture styles offered when writing a story. The ids and their drawing
// instructions live on the server (server/domain/imageStyles.js).
const art = import.meta.glob('./assets/styles/*.webp', { eager: true, import: 'default' })

export const IMAGE_STYLES = [
  ['watercolor', 'Watercolor'],
  ['colored-pencil', 'Colored pencil'],
  ['vintage', 'Vintage storybook'],
  ['ink', 'Black-and-white ink'],
  ['cartoon', 'Cartoon'],
  ['crayon', 'Crayon'],
  ['comic', 'Comic book'],
  ['paper-cutout', 'Paper cutout'],
  ['3d', '3D animated'],
  ['clay', 'Claymation'],
  ['pixel', 'Pixel art'],
  ['pastel', 'Soft pastel']
].map(([id, label]) => ({ id, label, thumb: art[`./assets/styles/${id}-thumb.webp`], sample: art[`./assets/styles/${id}.webp`] }))

export const SURPRISE = 'surprise'
const STORAGE_KEY = 'sb.style'

export const findStyle = (id) => IMAGE_STYLES.find((style) => style.id === id)

export const readStyleChoice = () => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    return findStyle(saved) ? saved : SURPRISE
  } catch {
    return SURPRISE
  }
}

export const saveStyleChoice = (choice) => {
  try { window.localStorage.setItem(STORAGE_KEY, choice) } catch {}
}

export const resolveStyle = (choice, random = Math.random) => choice === SURPRISE
  ? IMAGE_STYLES[Math.floor(random() * IMAGE_STYLES.length)].id
  : choice
