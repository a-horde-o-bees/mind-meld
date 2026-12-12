import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { NoRoom } from '@mind-meld/document/collab/operations'
import { useRoomWatch, type RoomWatch } from '../collab/fullness'
import type { Collection } from '../lib/collections'
import { onlyRemoves, refusing } from '../lib/fullness'
import { storageLink, type Refused } from '../lib/saving'

const listeners = new Set<(refused: Refused) => void>()

/** Tell the person, where they asked for it, that a new document, a copy or a change was not made, and why. */
export function showRefusal(refused: Refused): void {
  for (const listener of [...listeners]) listener(refused)
}

/**
 * Say every change refused for want of room that nothing on the way caught.
 * The app's controls let such a refusal go on, from wherever a change is
 * made, so it is heard here once rather than at each of them.
 */
export function sayRefusedChanges(page: Pick<Window, 'addEventListener'>, refusalFor: (reason: string) => Refused, show: (refused: Refused) => void = showRefusal): void {
  page.addEventListener('error', (event) => {
    if (!(event.error instanceof NoRoom)) return
    event.preventDefault()
    show(refusalFor(event.error.reason))
  })
  page.addEventListener('unhandledrejection', (event) => {
    if (!(event.reason instanceof NoRoom)) return
    event.preventDefault()
    show(refusalFor(event.reason.reason))
  })
}

/** What a box typed into does while its document has no room. */
export interface Typing {
  /** Whether a box going from `before` to `after` is taken: always while there is room, and only for taking text out while there is none. */
  takes(before: string, after: string): boolean
  /** Say that typing was refused, the first time only until the document has room again. */
  tell(reason: string): void
}

export function typingIn(watch: RoomWatch | null, show: (refused: Refused) => void = showRefusal): Typing {
  const tell = (reason: string) => {
    if (watch?.firstRefusal()) show(watch.refusal(reason))
  }
  return {
    tell,
    takes(before, after) {
      const reason = watch ? refusing(watch.current()) : null
      if (reason === null || onlyRemoves(before, after)) return true
      tell(reason)
      return false
    },
  }
}

/** What a box typed into does while the document on screen has no room. */
export function useTypingRefused(): Typing {
  const watch = useRoomWatch()
  return useMemo(() => typingIn(watch), [watch])
}

/** The notice a refusal raises, with the way to free the collection when someone open can. Closing it goes back to where the person was. */
export function RefusalNotice({ collections }: { collections: Collection[] }) {
  const [refused, setRefused] = useState<Refused | null>(null)
  const heading = useId()
  const ok = useRef<HTMLButtonElement>(null)
  const was = useRef<Element | null>(null)
  // The key that was refused may still be finishing as the notice opens, and a key's press or release would answer it unread.
  const armed = useRef(false)
  const dismiss = () => {
    setRefused(null)
    if (was.current instanceof HTMLElement && was.current.isConnected) was.current.focus()
  }

  useEffect(() => {
    listeners.add(setRefused)
    return () => {
      listeners.delete(setRefused)
    }
  }, [])

  useEffect(() => {
    if (!refused) return
    if (document.activeElement !== ok.current) was.current = document.activeElement
    armed.current = false
    ok.current?.focus()
    const opened = performance.now()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.timeStamp < opened) return
      if (event.key === 'Escape') dismiss()
      armed.current = true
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
          <button
            ref={ok}
            type="button"
            className="button button--primary"
            onClick={(event) => {
              if (event.detail === 0 && !armed.current) return
              dismiss()
            }}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  )
}
