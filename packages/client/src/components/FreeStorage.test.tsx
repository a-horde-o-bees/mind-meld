import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DAY, measure, NO_CHOICES, withAll, type HistorySizes } from '../lib/free-storage'
import { Confirm, DocumentRow, type Listed } from './FreeStorage'

const D1 = Date.UTC(2026, 11, 1)
const D2 = D1 + DAY
const D3 = D2 + DAY
const NOW = D3 + 15 * 60 * 60 * 1000
const axis = { first: D1, days: 3 }
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')

/** A document the room finished measuring, too large for it to measure 2 December's figure. */
const unmeasured: HistorySizes = {
  stored: 1000,
  contents: 400,
  days: [
    { day: '2026-12-01', start: D1, frees: 0, bytes: 100 },
    { day: '2026-12-02', start: D2, frees: null, bytes: null },
    { day: '2026-12-03', start: D3, frees: 400, bytes: null },
  ],
  complete: true,
}
const listed: Listed = { room: 'document_a', bytes: 1000, measured: measure(unmeasured), title: 'Plans', path: 'Work', listedId: null }

const rowAt = (cut: number) =>
  text(
    renderToStaticMarkup(
      <DocumentRow row={listed} loaded={{ sizes: unmeasured, error: null }} axis={axis} scale={400} now={NOW} choices={withAll(NO_CHOICES, cut)} onRetry={() => {}} onChoices={() => {}} />,
    ),
  )

describe('a document with a day that will never be measured, on the screen that frees storage', () => {
  it('says the day is not measured and that it is not cut there, and never reads as measuring', () => {
    const shown = rowAt(D2)
    expect(shown).toContain('not measured')
    expect(shown).toContain('here it keeps all its history')
    expect(shown).not.toMatch(/measuring/i)
    expect(shown).toContain('Frees 0 KB')
  })

  it('offers the days measured as they are', () => {
    const shown = rowAt(D3)
    expect(shown).not.toMatch(/measuring/i)
    expect(shown).not.toContain('instead')
  })

  it('confirms the cut it will make, and says changes still being made at midnight go with the day they began in', () => {
    const shown = text(
      renderToStaticMarkup(
        <Confirm rows={[listed]} choices={withAll(NO_CHOICES, D2)} freed={0} after={1000} limit={10_000} collectionName="Work" progress={{ stage: 'asking' }} onCancel={() => {}} onAccept={() => {}} />,
      ),
    )
    expect(shown).toContain('Plans keeps all its history')
    expect(shown).toContain('Changes still being made at that moment are kept with the day they began in, so discarding history before a date can also discard what was changed shortly after its midnight')
    expect(shown).not.toContain('kept whole')
  })
})
