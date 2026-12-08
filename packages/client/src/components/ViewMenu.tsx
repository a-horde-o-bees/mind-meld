import type * as Y from 'yjs'
import { addLens, lensOn, listLenses } from '../collab/screens'
import { chooseView, useChosenView } from '../lib/chosen-view'
import { setMode, useMode, type DocMode } from '../lib/doc-mode'
import { Menu } from './ui'

const SYSTEM: Record<Exclude<DocMode, 'view'>, string> = { shape: 'Edit shape', history: 'Version history' }

/**
 * The chooser of what the document shows: one of its views, or one of the two
 * the app makes of any document, its shape and its history. It names the one
 * on screen.
 */
export function ViewMenu({
  doc,
  documentId,
  canShape,
  onHome,
}: {
  /** The document as it is now, whose views are offered. */
  doc: Y.Doc
  documentId: string
  canShape: boolean
  /** Leave whatever page is open for the start of the view chosen. */
  onHome: () => void
}) {
  const chosen = useMode(documentId)
  // The shape editor is not offered to a reader or before the document holds anything, so it is not what is on screen either.
  const mode = chosen === 'shape' && !canShape ? 'view' : chosen
  const lenses = listLenses(doc)
  const current = lensOn(doc, useChosenView(documentId))
  const system = (to: Exclude<DocMode, 'view'>, close: () => void) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={mode === to}
      className={mode === to ? 'is-active' : ''}
      onClick={() => {
        setMode(documentId, to)
        close()
      }}
    >
      {SYSTEM[to]}
    </button>
  )
  return (
    <span className="doc__view">
      <Menu
        label={
          <>
            {mode === 'view' ? current.name || 'Untitled' : SYSTEM[mode]} <span aria-hidden="true">▾</span>
          </>
        }
        title="Choose what this document shows"
        align="right"
        className="doc__view-trigger"
      >
        {(close) => (
          <>
            {lenses.map((lens) => {
              const on = mode === 'view' && lens.id === current.id
              return (
                <button
                  key={lens.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  className={on ? 'is-active' : ''}
                  onClick={() => {
                    chooseView(documentId, lens.id)
                    setMode(documentId, 'view')
                    onHome()
                    close()
                  }}
                >
                  {lens.name || 'Untitled'}
                </button>
              )
            })}
            {canShape && (
              <button
                type="button"
                title={`Start a view as a copy of ${current.name || 'Untitled'} and shape it`}
                onClick={() => {
                  chooseView(documentId, addLens(doc, 'New view', current.id))
                  setMode(documentId, 'shape')
                  close()
                }}
              >
                + New view
              </button>
            )}
            <hr className="menu__rule" />
            {canShape && system('shape', close)}
            {system('history', close)}
          </>
        )}
      </Menu>
    </span>
  )
}
