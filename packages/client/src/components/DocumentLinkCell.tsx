import { useEffect, useState } from 'react'
import { useContents, useContentsValue } from '../collab/contents'
import { listRoomFor } from '../collab/docs'
import { useDoc } from '../collab/hooks'
import { documentLinkFromAddress, linkedDocument, locateDocument } from '../lib/document-link'
import { buildHash } from '../lib/router'
import { shownTitle, ShownIcon } from './UnsettledNames'

export function DocumentLinkCell({
  value,
  readOnly,
  onChange,
}: {
  value: string | null
  readOnly: boolean
  onChange: (value: string | null) => void
}) {
  const [draft, setDraft] = useState('')
  const [refused, setRefused] = useState(false)

  if (value !== null) {
    return (
      <span className="records__links">
        <LinkedDocument link={value} />
        {!readOnly && (
          <button type="button" className="records__unlink" title="Remove link" onClick={() => onChange(null)}>
            ✕
          </button>
        )}
      </span>
    )
  }
  if (readOnly) return null

  const commit = () => {
    if (draft.trim() === '') return
    const link = documentLinkFromAddress(draft.trim())
    setRefused(link === null)
    if (link !== null) {
      setDraft('')
      onChange(link)
    }
  }

  return (
    <input
      className={`table__input ${refused ? 'is-refused' : ''}`}
      value={draft}
      placeholder="Paste a document's address"
      aria-label="Paste a document's address"
      title={refused ? 'That is not the address of a document here. Copy it from the browser while the document is open.' : undefined}
      onChange={(event) => {
        setDraft(event.target.value)
        setRefused(false)
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit()
      }}
    />
  )
}

/** The linked document as this reader may see it: its current title, or nothing but "Unavailable". */
function LinkedDocument({ link }: { link: string }) {
  const [collectionId, setCollectionId] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    setCollectionId(null)
    const ask = () =>
      void locateDocument(link).then((found) => {
        if (current) setCollectionId(found)
      })
    ask()
    window.addEventListener('online', ask)
    return () => {
      current = false
      window.removeEventListener('online', ask)
    }
  }, [link])

  const target = linkedDocument(link)
  const listHandle = useDoc(collectionId ? listRoomFor(collectionId) : null, collectionId)
  const listDoc = listHandle?.doc ?? null
  const contents = useContents(listDoc, { id: collectionId ?? '', role: 'reader' })
  const listed = useContentsValue(contents, (read) => (target ? read.document(target.id) : null), null, [link])

  if (!collectionId || !target || !listed) {
    return (
      <span className="records__chip is-unavailable" title="This document is private, deleted or not reachable right now.">
        Unavailable
      </span>
    )
  }
  return (
    <a className="records__chip" href={buildHash({ collectionId, type: target.type, id: target.id })}>
      <ShownIcon thing={listed} /> {shownTitle(listed)}
    </a>
  )
}
