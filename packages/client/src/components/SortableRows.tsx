import { createContext, useContext, type CSSProperties, type ReactNode } from 'react'
import { useSortable } from '@dnd-kit/react/sortable'

// Where a row's grip attaches, handed down to wherever in the row the grip is drawn. Null where the row stays put.
const GripRef = createContext<((element: Element | null) => void) | null>(null)

const GRIP = { type: 'button', className: 'checklist__grip', title: 'Drag to reorder', 'aria-label': 'Drag to reorder' } as const

/** The grip of the table row it is drawn in. Nothing where the row stays put. */
export function Grip() {
  const handleRef = useContext(GripRef)
  if (!handleRef) return null
  return (
    <button {...GRIP} ref={handleRef}>
      ⠿
    </button>
  )
}

interface RowProps {
  id: string
  index: number
  className: string
  children: ReactNode
}

function DraggedTr({ id, index, className, children }: RowProps) {
  const { ref, handleRef, isDragSource } = useSortable({ id, index })
  return (
    <GripRef.Provider value={handleRef}>
      <tr ref={ref} className={isDragSource ? `${className} is-dragging` : className}>
        {children}
      </tr>
    </GripRef.Provider>
  )
}

// A row that stays put is a plain row: one handed to the drag library switched off is announced as disabled,
// and so is every control in it.

/** A table row that is dragged to a new place by the grip in its first cell. `fixed` leaves it where it is. */
export function SortableTr({ fixed, ...row }: RowProps & { fixed: boolean }) {
  return fixed ? <tr className={row.className}>{row.children}</tr> : <DraggedTr {...row} />
}

function DraggedRow({ id, index, className, style, children }: RowProps & { style?: CSSProperties }) {
  const { ref, handleRef, isDragSource } = useSortable({ id, index })
  return (
    <div ref={ref} style={style} className={isDragSource ? `${className} is-dragging` : className}>
      <button {...GRIP} ref={handleRef}>
        ⠿
      </button>
      {children}
    </div>
  )
}

/** A line that is dragged to a new place by its grip. `fixed` leaves it where it is, with no grip. */
export function SortableRow({ fixed, ...row }: RowProps & { fixed: boolean; style?: CSSProperties }) {
  return fixed ? (
    <div style={row.style} className={row.className}>
      {row.children}
    </div>
  ) : (
    <DraggedRow {...row} />
  )
}
