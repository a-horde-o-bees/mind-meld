import type * as Y from 'yjs'
import { openingBlocks, openingName, openingOn } from '../collab/blocks'
import { chooseView, useChosenView } from '../lib/chosen-view'
import { setMode, useMode, type DocMode } from '../lib/doc-mode'
import { Menu } from './ui'

const HISTORY = 'Version history'

/**
 * The chooser of what the document shows: one of the blocks it opens through,
 * or its history. It names the one on screen. Choosing a block while the
 * document is being changed leaves it being changed.
 */
export function ViewMenu({
  doc,
  documentId,
  onHome,
}: {
  /** The document as it is now, whose opening blocks are offered. */
  doc: Y.Doc
  documentId: string
  /** Leave whatever page is open for the block chosen. */
  onHome: () => void
}) {
  const chosen = useMode(documentId)
  const mode: Exclude<DocMode, 'shape'> = chosen === 'history' ? 'history' : 'view'
  const picked = useChosenView(documentId)
  const offered = openingBlocks(doc).map((block, at) => ({ id: block.id, name: openingName(block, at) }))
  const shown = openingOn(doc, picked)?.id ?? null
  const current = offered.find((each) => each.id === shown)
  return (
    <span className="doc__view">
      <Menu
        label={
          <>
            {mode === 'view' ? (current?.name ?? 'Untitled') : HISTORY} <span aria-hidden="true">▾</span>
          </>
        }
        title="Choose what this document shows"
        align="right"
        className="doc__view-trigger"
      >
        {(close) => (
          <>
            {offered.map((block) => {
              const on = mode === 'view' && block.id === shown
              return (
                <button
                  key={block.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  className={on ? 'is-active' : ''}
                  onClick={() => {
                    chooseView(documentId, block.id)
                    if (chosen === 'history') setMode(documentId, 'view')
                    onHome()
                    close()
                  }}
                >
                  {block.name}
                </button>
              )
            })}
            {offered.length > 0 && <hr className="menu__rule" />}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={mode === 'history'}
              className={mode === 'history' ? 'is-active' : ''}
              onClick={() => {
                setMode(documentId, 'history')
                close()
              }}
            >
              {HISTORY}
            </button>
          </>
        )}
      </Menu>
    </span>
  )
}
