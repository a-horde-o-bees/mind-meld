import { describe, expect, it } from 'vitest'
import { parseRetention } from './retention'

describe('typed history limits', () => {
  it('are whole numbers of days, zero included', () => {
    expect(parseRetention('30', '365')).toEqual({ detailDays: 30, snapshotDays: 365 })
    expect(parseRetention(' 0 ', '0')).toEqual({ detailDays: 0, snapshotDays: 0 })
  })

  it('are refused when empty, fractional, negative or past the most the server keeps', () => {
    for (const [detail, snapshot] of [['', '1'], ['1.5', '1'], ['-1', '1'], ['1', 'many'], ['3651', '1']]) {
      expect(parseRetention(detail!, snapshot!)).toBeNull()
    }
  })
})
