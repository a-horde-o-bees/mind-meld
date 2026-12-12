import { createContext, useContext, useState, type ReactNode } from 'react'
import type * as Y from 'yjs'
import type { Block } from '@mind-meld/document/collab/blocks'
import { changeAsking, type Channel } from '@mind-meld/document/collab/channel'
import { useRefusing } from '../collab/fullness'
import { useYValue } from '../collab/hooks'
import { NoRoom, OperationError } from '@mind-meld/document/collab/operations'
import { fieldsFor, matchFields, matchSlots, unfilled } from '@mind-meld/document/collab/outline'
import type { Reading } from '@mind-meld/document/collab/reading'
import { SchemaError } from '@mind-meld/document/collab/records'
import { question } from '@mind-meld/document/lib/delete-prompt'
import { calledAs, canMake, codeSavedBy, copyOf, deleteKept, hasCode, keepBlock, keepOver, liftBlock, listKept, exactFilling, newerFor, originOf, saverOf, type Filling, type Kept, type From, type SavedBlock, type TableSlot } from '@mind-meld/document/collab/saved-blocks'
import { UNKNOWN_WRITER } from '@mind-meld/document/lib/writers'
import type { Member } from '../lib/collections'
import { addable } from '../lib/fullness'
import { nameWriter, useWriterNames } from '../lib/writer-names'
import type { Reach } from './RecordsView'

/** Somewhere blocks are saved to and placed from: a collection, for everyone in it, or the person's own collection, for them alone. */
export interface ShelfSource {
  collection: string
  label: string
  /** The collection's index, which keeps its saved blocks. */
  index: Y.Doc
  /** The room of that index, which names who it recorded saving each. */
  room: string
  /** Whether this person may save there, save over what is there and take it away. */
  canSave: boolean
  /** The account of the person looking, whose own saving reads as "you". */
  me?: string
}

export interface Shelf extends ShelfSource {
  kept: Kept[]
  /** What to call a writer the shelf records. */
  nameOf: (writer: string) => string
}

export const Shelves = createContext<Shelf[]>([])

const NOBODY: readonly Member[] = []

/**
 * The shelves a document can reach, each with what is saved on it now and
 * what to call who saved each. There are never more than two: the document's
 * collection, whose members are `members`, and the person's own, whose only
 * member they are.
 */
export function useShelves(sources: ShelfSource[], members: readonly Member[] | null): Shelf[] {
  const [first, second] = sources
  const one = useYValue(first?.index.getMap('blocks'), () => (first ? listKept(first.index) : []), [first?.index])
  const two = useYValue(second?.index.getMap('blocks'), () => (second ? listKept(second.index) : []), [second?.index])
  const nameOne = useWriterNames(first?.room ?? '', members, savers(one))
  const nameTwo = useWriterNames(second?.room ?? '', NOBODY, savers(two))
  return [...(first ? [{ ...first, kept: one, nameOf: nameOne }] : []), ...(second ? [{ ...second, kept: two, nameOf: nameTwo }] : [])]
}

const savers = (kept: Kept[]) => kept.flatMap((each) => (each.by === undefined ? [] : [each.by]))

// Says whether it was made: a change the person chose not to make was not.
function attempt(change: () => unknown): boolean {
  try {
    return change() !== false
  } catch (err) {
    if (err instanceof NoRoom) throw err
    if (err instanceof OperationError) window.alert(`That cannot be done: ${err.reason}.`)
    else if (err instanceof SchemaError) window.alert(`That cannot be done: ${err.message}.`)
    else throw err
    return false
  }
}

/** Place a copy of a saved block with exactly the filling given, asking first where that loses what was changed in a copy it replaces. Says whether it was placed. */
function place(data: Channel, saved: SavedBlock, filling: Filling, at: { in?: string | null; from: From; make?: string[]; unwired?: true; replace?: string }): boolean {
  return changeAsking(data, [{ op: 'place_block', saved, filling: exactFilling(saved, filling), ...at }], (consequences) => window.confirm(question(consequences))) !== null
}

const from = (shelf: ShelfSource, kept: Kept): From => ({ collection: shelf.collection, block: kept.id, version: kept.version })

/** Who saved a block, as the collection recorded them: "you" for the person looking, and "Unknown" where nobody was recorded or that is not known yet. */
export function saverSaid(shelf: Pick<Shelf, 'me' | 'nameOf'> | undefined, by: string | undefined): string {
  if (by !== undefined && shelf?.me !== undefined && by === shelf.me) return 'you'
  return (shelf?.nameOf ?? ((writer: string) => nameWriter(writer, {})))(by ?? UNKNOWN_WRITER)
}

/** That a saved block holds code, and who saved it, in a line. */
export const codeSaid = (shelf: Shelf, by: string | undefined) => `Contains code, saved to ${shelf.label} by ${saverSaid(shelf, by)}. It runs apart from the app and reaches only the tables it is wired to.`

/**
 * What a block's ⋯ menu offers for keeping it: a second copy beside it, saving
 * it to a shelf, and saving it over the saved block it came from.
 */
export function SaveActions({ reach, block, shown, index, close }: { reach: Reach; block: Block; /** What the block is called where it has no name of its own. */ shown: string; index: number; close: () => void }) {
  const shelves = useContext(Shelves)
  const { doc, data } = reach
  const origin = originOf(doc, block.id)
  const home = origin ? shelves.find((shelf) => shelf.collection === origin.collection && shelf.canSave) : undefined
  const original = home?.kept.find((kept) => kept.id === origin!.block)
  const full = useRefusing()
  const run = (change: () => void) => {
    attempt(change)
    close()
  }
  return (
    <>
      <button
        type="button"
        {...addable(full, 'A second copy beside this one, wired to the same tables and fields')}
        onClick={() =>
          run(() => {
            data.change([{ op: 'duplicate_block', block: block.id }])
          })
        }
      >
        Duplicate
      </button>
      {shelves
        .filter((shelf) => shelf.canSave)
        .map((shelf) => (
          <button
            key={shelf.collection}
            type="button"
            {...addable(full, 'Keep it to place in other documents. It is saved without data: each table and field it uses is filled in where it is placed')}
            onClick={() =>
              run(() => {
                const { saved, wired, pieces } = liftBlock(doc, block.id)
                const kept = keepBlock(shelf.index, calledAs(saved, shown))
                // This block is the first copy of what was just saved, so it can be saved over it later.
                data.change([{ op: 'set_origin', block: block.id, origin: { ...from(shelf, kept), filling: wired, pieces } }])
              })
            }
          >
            Save to {shelf.label}
          </button>
        ))}
      {home && original && origin && (
        <button
          type="button"
          {...addable(full, 'Replace the saved block with this one. Every copy placed from it then offers the newer version')}
          onClick={() =>
            run(() => {
              if (!window.confirm(`Save this over “${original.saved.name}” in ${home.label}? Every copy placed from it will offer the newer version.`)) return
              const { saved, wired, pieces } = liftBlock(doc, block.id, origin.filling)
              const kept = keepOver(home.index, original.id, calledAs(saved, original.saved.name || shown))
              data.change([{ op: 'set_origin', block: block.id, origin: { ...from(home, kept), filling: wired, pieces } }])
            })
          }
        >
          Save over “{original.saved.name}”
        </button>
      )}
    </>
  )
}

/** What is being placed while its slots are filled in. */
interface Asking {
  shelf: Shelf
  kept: Kept
}

/**
 * The saved blocks an add menu offers, under the shelf each is on. One whose
 * slots the document fills by name is placed at once, and any other asks.
 */
export function SavedOffers({ reach, holder, close, onAsk }: { reach: Reach; holder: string | null; close: () => void; onAsk: (asking: Asking) => void }) {
  const shelves = useContext(Shelves)
  const [open, setOpen] = useState<string | null>(null)
  const { data, shown } = reach
  return (
    <>
      {shelves
        .filter((shelf) => shelf.kept.length > 0)
        .map((shelf) => (
          <span key={shelf.collection} className="menu__group">
            <button type="button" title="Blocks saved to place again" aria-expanded={open === shelf.collection} onClick={() => setOpen(open === shelf.collection ? null : shelf.collection)}>
              Saved in {shelf.label} <span aria-hidden="true">{open === shelf.collection ? '▾' : '▸'}</span>
            </button>
            {open === shelf.collection &&
              shelf.kept.map((kept) => (
                <span key={kept.id} className="menu__template">
                  <button
                    type="button"
                    className="menu__nested"
                    onClick={() => {
                      const filling = matchSlots(shown, kept.saved)
                      if (unfilled(shown, kept.saved, filling).length === 0) attempt(() => place(data, kept.saved, filling, { in: holder, from: from(shelf, kept) }))
                      else onAsk({ shelf, kept })
                      close()
                    }}
                  >
                    {kept.saved.name || 'Untitled'}
                    {hasCode(kept.saved) && (
                      <span className="menu__code" title={codeSaid(shelf, kept.by)}>
                        code
                      </span>
                    )}
                  </button>
                  {shelf.canSave && (
                    <button
                      type="button"
                      className="menu__remove"
                      title="Delete this saved block"
                      aria-label={`Delete the saved block ${kept.saved.name || 'Untitled'}`}
                      onClick={() => {
                        if (window.confirm(`Delete the saved block “${kept.saved.name || 'Untitled'}” from ${shelf.label}? Copies already placed stay.`)) deleteKept(shelf.index, kept.id)
                      }}
                    >
                      ✕
                    </button>
                  )}
                </span>
              ))}
          </span>
        ))}
    </>
  )
}

/** The asking that follows choosing a saved block the document cannot fill by name. */
export function PlaceAsked({ reach, holder, asking, onDone }: { reach: Reach; holder: string | null; asking: Asking | null; onDone: () => void }) {
  const { data, shown } = reach
  if (!asking) return null
  const { shelf, kept } = asking
  return (
    <FillSlots
      shown={shown}
      saved={kept.saved}
      start={matchSlots(shown, kept.saved)}
      action="Place"
      also={hasCode(kept.saved) ? codeSaid(shelf, kept.by) : undefined}
      onCancel={onDone}
      onFilled={(filling, make) => {
        if (attempt(() => place(data, kept.saved, filling, { in: holder, from: from(shelf, kept), make }))) onDone()
      }}
      onLacking={(filling, make) => {
        if (attempt(() => place(data, kept.saved, filling, { in: holder, from: from(shelf, kept), make, unwired: true }))) onDone()
      }}
    />
  )
}

const NEW = '+'

/**
 * Filling the slots of a saved block: for each table it needs, a table of
 * the document or a new one, and under a table of the document a field for
 * each field it needs of it, or a new one.
 */
function FillSlots({
  shown,
  saved,
  start,
  action,
  note,
  also,
  onFilled,
  onLacking,
  onCancel,
}: {
  shown: Reading
  saved: SavedBlock
  start: Filling
  action: string
  note?: ReactNode
  /** Something else to say of what is being placed. */
  also?: string
  onFilled: (filling: Filling, make: string[]) => void
  /** Place it with what is chosen so far, lacking the rest. Left out where that is not offered. */
  onLacking?: (filling: Filling, make: string[]) => void
  onCancel: () => void
}) {
  const [filling, setFilling] = useState<Filling>(start)
  const [make, setMake] = useState<string[]>([])
  const tables = shown.tables()
  const without = (slots: string[], of: Filling): Filling => Object.fromEntries(Object.entries(of).filter(([slot]) => !slots.includes(slot)))
  const pickTable = (slot: TableSlot, value: string) => {
    const mine = [slot.id, ...slot.fields.map((field) => field.id)]
    setMake([...make.filter((each) => !mine.includes(each)), ...(value === NEW ? [slot.id] : [])])
    setFilling({ ...without(mine, filling), ...(value === NEW || value === '' ? {} : { [slot.id]: value, ...matchFields(shown, slot, value) }) })
  }
  const pickField = (slot: string, value: string) => {
    setMake([...make.filter((each) => each !== slot), ...(value === NEW ? [slot] : [])])
    setFilling({ ...without([slot], filling), ...(value === NEW || value === '' ? {} : { [slot]: value }) })
  }
  const ready = saved.slots.every((slot) => make.includes(slot.id) || (filling[slot.id] !== undefined && slot.fields.every((field) => make.includes(field.id) || filling[field.id] !== undefined)))
  return (
    <div className="modal" onClick={onCancel}>
      <div
        className="modal__panel"
        role="dialog"
        aria-modal="true"
        aria-label={`What “${saved.name || 'Untitled'}” shows here`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      >
        <h2>What “{saved.name || 'Untitled'}” shows here</h2>
        <p className="modal__note">{note ?? 'It was saved without data. Choose the table and fields of this document that fill each place it had.'}</p>
        {also && <p className="modal__note">{also}</p>}
        {saved.slots.map((slot) => {
          const made = make.includes(slot.id)
          const table = filling[slot.id]
          return (
            <fieldset key={slot.id} className="slots__table">
              <label>
                <span>{slot.name || 'A table'}</span>
                <select value={made ? NEW : (table ?? '')} aria-label={`Table for ${slot.name || 'a table'}`} onChange={(event) => pickTable(slot, event.target.value)} autoFocus={slot === saved.slots[0]}>
                  <option value="">Choose a table</option>
                  {tables.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.name || 'Untitled'}
                    </option>
                  ))}
                  {slot.fields.every(canMake) && <option value={NEW}>New table “{slot.name || 'Untitled'}”</option>}
                </select>
              </label>
              {made && slot.fields.length > 0 && <p className="slots__made">With the fields {slot.fields.map((field) => field.name || 'Untitled').join(', ')}.</p>}
              {!made &&
                table !== undefined &&
                slot.fields.map((field) => (
                  <label key={field.id} className="slots__field">
                    <span>{field.name || 'A field'}</span>
                    <select value={make.includes(field.id) ? NEW : (filling[field.id] ?? '')} aria-label={`Field for ${field.name || 'a field'}`} onChange={(event) => pickField(field.id, event.target.value)}>
                      <option value="">Choose a field</option>
                      {fieldsFor(shown, field, table).map((each) => (
                        <option key={each.id} value={each.id}>
                          {each.name || 'Untitled'}
                        </option>
                      ))}
                      {canMake(field) && <option value={NEW}>New field “{field.name || 'Untitled'}”</option>}
                    </select>
                  </label>
                ))}
            </fieldset>
          )
        })}
        <div className="modal__actions">
          <button type="button" className="button button--primary" disabled={!ready} onClick={() => onFilled(filling, make)}>
            {action}
          </button>
          {onLacking && !ready && (
            <button type="button" className="button" title="It stays greyed out, saying what it lacks, until it is wired" onClick={() => onLacking(filling, make)}>
              Place anyway
            </button>
          )}
          <button type="button" className="button button--ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * On a copy placed from a saved block that has been saved over since: the
 * offer of the newer one, which takes the copy's place wired as the copy was.
 */
export function NewerNotice({ reach, block }: { reach: Reach; block: Block }) {
  const shelves = useContext(Shelves)
  const [asking, setAsking] = useState(false)
  const full = useRefusing()
  const { doc, data, shown } = reach
  const origin = originOf(doc, block.id)
  const shelf = origin ? shelves.find((each) => each.collection === origin.collection) : undefined
  const newer = shelf ? newerFor(origin, shelf.collection, shelf.kept) : null
  if (!origin || !shelf || !newer) return null
  const start = { ...matchSlots(shown, newer.saved), ...origin.filling }
  const take = (filling: Filling, make: string[] = []) => attempt(() => shown.block(block.id) && place(data, newer.saved, filling, { replace: block.id, from: from(shelf, newer), make }))
  return (
    <p className="blocks__newer">
      Newer version available
      <button
        type="button"
        className="button"
        {...addable(full, `“${newer.saved.name || 'Untitled'}” in ${shelf.label} was saved again after this copy was placed`)}
        onClick={() => {
          if (unfilled(shown, newer.saved, start).length > 0) setAsking(true)
          else take(start)
        }}
      >
        Take it
      </button>
      {asking && (
        <FillSlots
          shown={shown}
          saved={newer.saved}
          start={start}
          action="Replace"
          note="The newer version needs something this copy did not."
          onCancel={() => setAsking(false)}
          onFilled={(filling, make) => {
            if (take(filling, make)) setAsking(false)
          }}
        />
      )}
    </p>
  )
}

/** What a block lacks as a sentence: "a table for Orders and a field for Who in Tasks". */
export function lackingSaid(lacking: string[]): string {
  return lacking.length < 2 ? lacking.join('') : `${lacking.slice(0, -1).join(', ')} and ${lacking.at(-1)}`
}

/**
 * On a block that lacks a table or field it is wired to: what it lacks, and
 * for a copy of a saved block the way to wire it, which places the saved
 * block again where the copy stands.
 */
export function LackingNotice({ reach, block }: { reach: Reach; block: Block }) {
  const shelves = useContext(Shelves)
  const [asking, setAsking] = useState(false)
  const { doc, data, shown } = reach
  const lacking = shown.lacking(block.id)
  if (lacking.length === 0) return null
  const copy = copyOf(doc, block.id)
  const shelf = copy?.origin.lacking ? shelves.find((each) => each.collection === copy.origin.collection) : undefined
  const kept = shelf?.kept.find((each) => each.id === copy!.origin.block)
  return (
    <p className="blocks__lacking" role="note">
      It shows nothing until it is wired: it lacks {lackingSaid(lacking)}.
      {copy && shelf && kept ? (
        <button type="button" className="button" title={`Choose what fills each place “${kept.saved.name || 'Untitled'}” has, in this document`} onClick={() => setAsking(true)}>
          Wire it
        </button>
      ) : (
        ' Choose what it shows below, or delete it.'
      )}
      {asking && copy && shelf && kept && (
        <FillSlots
          shown={shown}
          saved={kept.saved}
          start={{ ...matchSlots(shown, kept.saved), ...copy.origin.filling }}
          action="Wire"
          note="Choose the table and fields of this document that fill each place it has. The copy is placed again, wired."
          onCancel={() => setAsking(false)}
          onFilled={(filling, make) => {
            if (attempt(() => shown.block(copy.root) && place(data, kept.saved, filling, { replace: copy.root, from: from(shelf, kept), make }))) setAsking(false)
          }}
        />
      )}
    </p>
  )
}

/**
 * On a copy of a saved block that holds a coded block: that it contains code
 * and who saved it. Left out only where the person looking is recorded saving
 * that code themselves. It asks nothing, since what the code can reach is
 * already bounded.
 */
export function CodeNotice({ reach, block }: { reach: Reach; block: Block }) {
  const shelves = useContext(Shelves)
  const origin = originOf(reach.doc, block.id)
  if (!origin || !origin.pieces.some((piece) => reach.shown.block(piece)?.kind === 'code')) return null
  const shelf = origin.collection === '' ? undefined : shelves.find((each) => each.collection === origin.collection)
  if (shelf && codeSavedBy((id) => reach.shown.block(id), origin, shelf.kept, shelf.me)) return null
  return (
    <p className="blocks__code" role="note">
      Contains code, saved{shelf ? ` to ${shelf.label}` : ''} by {saverSaid(shelf, shelf ? saverOf(origin, shelf.kept) : undefined)}. It runs apart from the app and reaches only the tables it is wired to.
    </p>
  )
}
