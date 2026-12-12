import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import type { ReactNode } from 'react'
import { DRAG_SENSORS } from '../lib/drag'
import { Menu } from './ui'

/** Things in an order that matters: each is dragged to its place by its handle or removed, and more are added from a menu. */
export function Ordered<T>({
  label,
  items,
  describe,
  detail,
  options,
  onChange,
  bare = false,
}: {
  label: string
  items: T[]
  describe: (item: T) => string
  detail?: (item: T, replace: (next: T) => void) => ReactNode
  /** Among a thing's configuration, where an empty list is said by its Add alone. */
  bare?: boolean
  options: { label: string; item: T }[]
  onChange: (next: T[]) => void
}) {
  // What is dragged is known by what it is, since an item has no id of its own; the same thing twice is told apart by its turn.
  const seen = new Map<string, number>()
  const keys = items.map((item) => {
    const said = JSON.stringify(item)
    const turn = seen.get(said) ?? 0
    seen.set(said, turn + 1)
    return `${said}#${turn}`
  })
  return (
    <div className="blocks__ordered">
      <div className="structure__label">{label}</div>
      <DragDropProvider
        sensors={DRAG_SENSORS}
        onDragEnd={(event) => {
          const source = event.operation.source
          if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
          const next = [...items]
          const [moved] = next.splice(source.sortable.initialIndex, 1)
          next.splice(source.sortable.index, 0, moved!)
          onChange(next)
        }}
      >
        <ul className="structure__fields">
          {items.map((item, at) => (
            <OrderedRow key={keys[at]} id={keys[at]!} index={at} name={describe(item)} bare={bare} onRemove={() => onChange(items.filter((_, index) => index !== at))}>
              {detail?.(item, (next) => onChange(items.map((each, index) => (index === at ? next : each))))}
            </OrderedRow>
          ))}
        </ul>
      </DragDropProvider>
      {items.length === 0 && !bare && <p className="structure__hint">Nothing yet.</p>}
      {options.length > 0 && (
        <Menu label="+ Add" title={`Add to ${label.toLowerCase()}`} align="left" className="records__add">
          {(close) => (
            <>
              {options.map((option, at) => (
                <button
                  key={at}
                  type="button"
                  onClick={() => {
                    onChange([...items, option.item])
                    close()
                  }}
                >
                  {option.label}
                </button>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  )
}

function OrderedRow({ id, index, name, bare, onRemove, children }: { id: string; index: number; name: string; bare: boolean; onRemove: () => void; children?: ReactNode }) {
  const { ref, handleRef, isDragSource } = useSortable({ id, index })
  return (
    <li ref={ref} className={isDragSource ? 'structure__item is-dragging' : 'structure__item'}>
      <div className="structure__field">
        <button type="button" className="checklist__grip" ref={handleRef} title="Drag to reorder" aria-label={`Drag ${name} to reorder`}>
          ⠿
        </button>
        {!bare && <span className="blocks__item">{name}</span>}
        {children}
        <span className="structure__tools">
          <button type="button" className="structure__tool is-danger" title={`Take ${name} off this page. Nothing stored is deleted.`} onClick={onRemove}>
            Remove
          </button>
        </span>
      </div>
    </li>
  )
}
