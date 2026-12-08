import { setMode, useMode, type DocMode } from '../lib/doc-mode'
import { Menu } from './ui'

/** What the document's own view is called until it is given a name. */
export const MAIN_VIEW = 'Main view'

const SYSTEM: Record<Exclude<DocMode, 'view'>, string> = { shape: 'Edit shape', history: 'Version history' }

/**
 * The chooser of what the document shows: one of its views, or one of the two
 * the app makes of any document, its shape and its history. It names the one
 * on screen.
 */
export function ViewMenu({ documentId, canShape }: { documentId: string; canShape: boolean }) {
  const chosen = useMode(documentId)
  // The shape editor is not offered to a reader or before the document holds anything, so it is not what is on screen either.
  const mode = chosen === 'shape' && !canShape ? 'view' : chosen
  const option = (to: DocMode, label: string) => (close: () => void) => (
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
      {label}
    </button>
  )
  return (
    <span className="doc__view">
      <Menu
        label={
          <>
            {mode === 'view' ? MAIN_VIEW : SYSTEM[mode]} <span aria-hidden="true">▾</span>
          </>
        }
        title="Choose what this document shows"
        align="right"
        className="doc__view-trigger"
      >
        {(close) => (
          <>
            {option('view', MAIN_VIEW)(close)}
            <hr className="menu__rule" />
            {canShape && option('shape', SYSTEM.shape)(close)}
            {option('history', SYSTEM.history)(close)}
          </>
        )}
      </Menu>
    </span>
  )
}
