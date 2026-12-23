// Picture styles a story can be drawn in. The web app holds the matching labels
// and sample pictures (web/apps/storybook/src/imageStyles.js).
export const IMAGE_STYLES = {
  watercolor: 'a loose watercolor painting with soft washes, visible paper texture and gentle color bleeds',
  'colored-pencil': 'a colored pencil drawing with visible layered strokes and light shading on white paper',
  vintage: 'a vintage early 1900s storybook plate with fine ink outlines, muted earthy colors and an aged print look',
  ink: 'a black-and-white pen and ink drawing with cross-hatching and no color at all',
  cartoon: 'a bright, bold cartoon with clean outlines, flat vivid colors and expressive faces',
  crayon: "a child's wax crayon drawing with thick, waxy, uneven strokes and simple shapes",
  comic: 'a classic comic book panel with heavy black inks, halftone dots and saturated colors',
  'paper-cutout': 'a layered paper cutout collage with crisp cut edges, textured craft paper and small real shadows',
  '3d': 'a polished 3D animated film still with soft rounded characters and warm cinematic lighting',
  clay: 'a stop-motion claymation scene with handmade modeling clay figures, fingerprints and miniature sets',
  pixel: 'detailed 16-bit pixel art with a limited palette and clearly visible square pixels',
  pastel: 'a dreamy soft pastel drawing with hazy edges, powdery texture and pale, gentle colors'
}

export const isImageStyle = (value) => typeof value === 'string' && Object.hasOwn(IMAGE_STYLES, value)
