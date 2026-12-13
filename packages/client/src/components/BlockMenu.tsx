import { openingBlocks, openingName, openingOn } from '@mind-meld/core/collab/structure-source'
import type { Reading } from '@mind-meld/core/collab/reading'
import { chooseBlock, useChosenBlock } from '../lib/chosen-block'
import { setMode, useMode, type DocMode } from '../lib/doc-mode'
import { Menu } from './ui'

const HISTORY = 'History'

/**
 * The chooser of what the document shows: one of the blocks it opens through,
 * or its history. It names the one on screen. Choosing a block while the
 * document is being changed leaves it being changed.
 */
export function BlockMenu({
  shown,
  documentId,
  onHome,
}: {
  /** The document as it is now, whose opening blocks are offered. */
  shown: Reading
  documentId: string
  /** Leave whatever page is open for the block chosen. */
  onHome: () => void
}) {
  const chosen = useMode(documentId)
  const mode: Exclude<DocMode, 'edit'> = chosen === 'history' ? 'history' : 'view'
  const picked = useChosenBlock(documentId)
  const offered = openingBlocks(shown).map((block, at) => ({ id: block.id, name: openingName(block, at) }))
  const on = openingOn(shown, picked)?.id ?? null
  const current = offered.find((each) => each.id === on)
  return (
    <span className="document__block">
      <Menu
        label={
          <>
            {mode === 'view' ? (current?.name ?? 'Untitled') : HISTORY} <span aria-hidden="true">▾</span>
          </>
        }
        title="Choose what this document shows"
        align="right"
        className="document__block-trigger"
      >
        {(close) => (
          <>
            {offered.map((block) => {
              const active = mode === 'view' && block.id === on
              return (
                <button
                  key={block.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={active ? 'is-active' : ''}
                  onClick={() => {
                    chooseBlock(documentId, block.id)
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
