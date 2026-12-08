import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Grip, SortableRow, SortableTr } from './SortableRows'

// The drag library marks a row handed to it switched off as disabled once it is in the page, which no markup
// rendered here shows. So what is checked is that a row that stays put is never handed to it.
const useSortable = vi.hoisted(() => vi.fn(() => ({ ref: () => {}, handleRef: () => {}, isDragSource: false })))
vi.mock('@dnd-kit/react/sortable', () => ({ useSortable }))

beforeEach(() => useSortable.mockClear())

describe('a row that cannot be dragged', () => {
  it('is a plain line with no grip, so nothing in it is announced as disabled', () => {
    const line = renderToStaticMarkup(
      <SortableRow id="a" index={0} fixed className="checklist__row" style={{ paddingLeft: 28 }}>
        <button type="button">Open</button>
      </SortableRow>,
    )
    expect(line).toBe('<div style="padding-left:28px" class="checklist__row"><button type="button">Open</button></div>')
    expect(useSortable).not.toHaveBeenCalled()
  })

  it('is a plain table row whose first cell draws no grip', () => {
    const row = renderToStaticMarkup(
      <table>
        <tbody>
          <SortableTr id="a" index={0} fixed className="table__row">
            <td>
              <Grip />
              Milk
            </td>
          </SortableTr>
        </tbody>
      </table>,
    )
    expect(row).toBe('<table><tbody><tr class="table__row"><td>Milk</td></tr></tbody></table>')
    expect(useSortable).not.toHaveBeenCalled()
  })
})

describe('a row that can be dragged', () => {
  it('is handed to the drag library and carries its grip', () => {
    const line = renderToStaticMarkup(
      <SortableRow id="a" index={2} fixed={false} className="checklist__row">
        Milk
      </SortableRow>,
    )
    expect(useSortable).toHaveBeenCalledWith({ id: 'a', index: 2 })
    expect(line).toContain('aria-label="Drag to reorder"')
  })
})
