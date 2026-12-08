import type * as Y from 'yjs'
import { listBlocks, openingBlocks, openingName, openingOn } from '../collab/blocks'
import { lensOn, listLenses } from '../collab/screens'
import { chooseView, useChosenView } from '../lib/chosen-view'
import { setMode, useMode, type DocMode } from '../lib/doc-mode'
import { Menu } from './ui'

const HISTORY = 'Version history'

/**
 * The chooser of what the document shows: one of the blocks it opens through,
 * or one of the two things the app makes of any document, its shape and its
 * history. It names the one on screen. A document that holds no blocks offers
 * its views there.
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
  const picked = useChosenView(documentId)
  const opening = openingBlocks(doc)
  const drawn = listBlocks(doc).length > 0
  const labels: Record<Exclude<DocMode, 'view'>, string> = { shape: drawn ? 'Edit data model and blocks' : 'Edit data model and views', history: HISTORY }
  const offered = drawn ? opening.map((block, at) => ({ id: block.id, name: openingName(block, at) })) : listLenses(doc).map((lens) => ({ id: lens.id, name: lens.name || 'Untitled' }))
  const shown = drawn ? (openingOn(doc, picked)?.id ?? null) : lensOn(doc, picked).id
  const current = offered.find((each) => each.id === shown)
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
      {labels[to]}
    </button>
  )
  return (
    <span className="doc__view">
      <Menu
        label={
          <>
            {mode === 'view' ? (current?.name ?? 'Untitled') : labels[mode]} <span aria-hidden="true">▾</span>
          </>
        }
        title="Choose what this document shows"
        align="right"
        className="doc__view-trigger"
      >
        {(close) => (
          <>
            {offered.map((lens) => {
              const on = mode === 'view' && lens.id === shown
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
                  {lens.name}
                </button>
              )
            })}
            <hr className="menu__rule" />
            {canShape && system('shape', close)}
            {system('history', close)}
          </>
        )}
      </Menu>
    </span>
  )
}
