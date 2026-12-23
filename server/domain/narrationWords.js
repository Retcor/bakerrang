// Turns per-character speech timing into the words the web app displays, that is
// cleanStoryText(reply).split(/\s+/). Audio tags and markdown emphasis are never
// shown, and no space is shown before punctuation.
const PUNCTUATION = /[.,!?;:…]/
const SPACE = /\s/

export const createWordTracker = () => {
  let word = ''
  let start = 0
  let gap = false
  let depth = 0

  return {
    // Returns the words this input completed. The newest word is held back,
    // because punctuation arriving later may still belong to it.
    push (characters, startTimes) {
      const completed = []
      characters.forEach((entry, index) => {
        for (const character of entry) {
          if (character === '[') {
            depth += 1
            gap = true
          } else if (character === ']') {
            if (depth) depth -= 1
          } else if (depth || character === '*' || character === '_') {
            continue
          } else if (SPACE.test(character)) {
            gap = true
          } else {
            if (word && gap && !PUNCTUATION.test(character)) {
              completed.push({ word, start })
              word = ''
            }
            if (!word) start = startTimes[index]
            word += character
            gap = false
          }
        }
      })
      return completed
    },
    flush () {
      const completed = word ? [{ word, start }] : []
      word = ''
      return completed
    }
  }
}
