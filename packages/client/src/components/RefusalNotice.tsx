import { useEffect, useId, useRef, useState } from 'react'
import type { Collection } from '../lib/collections'
import { storageLink, type Refused } from '../lib/saving'

const listeners = new Set<(refused: Refused) => void>()

/** Tell the person, where they asked for it, that a new document or a copy was not made, and why. */
export function showRefusal(refused: Refused): void {
  for (const listener of [...listeners]) listener(refused)
}

/** The notice a refused new document or copy raises, with the way to free the collection when someone open can. */
export function RefusalNotice({ collections }: { collections: Collection[] }) {
  const [refused, setRefused] = useState<Refused | null>(null)
  const heading = useId()
  const ok = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    listeners.add(setRefused)
    return () => {
      listeners.delete(setRefused)
    }
  }, [])

  useEffect(() => {
    if (!refused) return
    ok.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRefused(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [refused])

  if (!refused) return null
  const collection = collections.find((each) => each.id === refused.collectionId)
  const link = collection ? storageLink(collection) : null
  return (
    <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby={heading}>
      <div className="modal__panel">
        <h2 id={heading}>Not made</h2>
        <p>{refused.message}</p>
        <div className="modal__actions">
          {link && (
            <a className="button saving__act" href={link.href} onClick={() => setRefused(null)}>
              {link.label}
            </a>
          )}
          <button ref={ok} type="button" className="button button--primary" onClick={() => setRefused(null)}>
            OK
          </button>
        </div>
      </div>
    </div>
  )
}
