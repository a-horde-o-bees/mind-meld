import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sheet = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const rule = (selector: string) => sheet.match(new RegExp(`(?:^|\\n)${selector} \\{([^}]*)\\}`))?.[1] ?? ''

describe('the stylesheet', () => {
  it('gives a drop-down and its options their own text and background, so neither is left to what surrounds it', () => {
    for (const selector of ['select', 'select option,\\nselect optgroup']) {
      expect(rule(selector)).toMatch(/\bcolor: var\(--text\);/)
      expect(rule(selector)).toMatch(/background-color: var\(--bg\);/)
    }
  })
})

describe('typing a new line', () => {
  // With it the browser answers Enter on a phone by putting a newline character into the paragraph, which reads back as a space,
  // where the editor waits for a new block to know Enter was pressed.
  it('leaves the editor a rich text box, so Enter on a phone keyboard starts a new paragraph', () => {
    expect(sheet).not.toContain('plaintext-only')
  })
})
