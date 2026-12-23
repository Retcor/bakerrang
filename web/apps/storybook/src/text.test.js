import { describe, expect, it } from 'vitest'
import { cleanStoryText, deriveTitle } from './text.js'

describe('story text helpers', () => {
  it('strips simple markdown and never shows audio tags', () => {
    expect(cleanStoryText('[whispers] Hush [sighs] , she said. [short pause] Run!')).toBe('Hush, she said. Run!')
    expect(cleanStoryText('## **A bright** _night_.')).toBe('A bright night.')
  })

  it('derives a bounded title', () => {
    expect(deriveTitle('  a lighthouse learns to sing  ')).toBe('A lighthouse learns to sing')
    expect(deriveTitle('x'.repeat(100))).toHaveLength(80)
  })
})
