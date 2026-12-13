import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import type * as Y from 'yjs'
import type { Block } from '@mind-meld/core/collab/blocks'
import { changeAsking, type Channel } from '@mind-meld/core/collab/channel'
import { useRefusing } from '../collab/fullness'
import { NoRoom, OperationError } from '@mind-meld/core/collab/operations'
import { fieldsFor, matchFields, matchSlots, unfilled } from '@mind-meld/core/collab/structure-source'
import type { Reading } from '@mind-meld/core/collab/reading'
import { RefusedChange } from '@mind-meld/core/collab/records'
import { question } from '@mind-meld/core/lib/delete-prompt'
import { calledAs, canMake, codeSavedBy, copyOf, hasCode, liftBlock, exactFilling, newerFor, originOf, saverOf, type Filling, type CustomBlockEntry, type From, type CustomBlock, type TableSlot } from '@mind-meld/core/collab/custom-blocks'
import type { LocalCollection } from '@mind-meld/core/collab/collection-channel'
import { deleteCustomBlock } from '../collab/deleting'
import { conflictedIn, contentsOf, useContents, useContentsConflicts, useContentsValue } from '../collab/contents'
import { UNKNOWN_WRITER } from '@mind-meld/core/lib/writers'
import { UNSETTLED_WORDS } from '@mind-meld/core/lib/unsettled'
import type { Member } from '../lib/collections'
import { addable } from '../lib/fullness'
import { nameWriter, useWriterNames } from '../lib/writer-names'
import { RenameInput } from './ui'
import type { Reach } from './RecordsView'

/** Somewhere blocks are saved to and placed from: a collection, for everyone in it, or the person's own collection, for them alone. */
export interface CollectionCustomBlocksSource {
  collection: string
  label: string
  /** The collection's list, which keeps its custom blocks. */
  list: Y.Doc
  /** The room of that list, which names who it recorded saving each. */
  room: string
  /** Whether this person may save there, save over what is there and take it away. */
  canSave: boolean
  /** The account of the person looking, whose own saving reads as "you". */
  me?: string
}

export interface CollectionCustomBlocks extends CollectionCustomBlocksSource {
  entries: CustomBlockEntry[]
  /** What to call a writer the collection's list records. */
  nameOf: (writer: string) => string
  /** The custom blocks saved over two ways apart, kept in the collection's conflicts until one is kept. */
  unsettled?: ReadonlySet<string>
}

export const ReachableCustomBlocks = createContext<CollectionCustomBlocks[]>([])

const NOBODY: readonly Member[] = []

/**
 * The collections whose custom blocks a document can reach, each with what is saved to it now and
 * what to call who saved each. There are never more than two: the document's
 * collection, whose members are `members`, and the person's own, whose only
 * member they are.
 */
export function useCollectionCustomBlocks(sources: CollectionCustomBlocksSource[], members: readonly Member[] | null): CollectionCustomBlocks[] {
  const [first, second] = sources
  const firstContents = useContents(first?.list ?? null, { id: first?.collection ?? '' })
  const secondContents = useContents(second?.list ?? null, { id: second?.collection ?? '' })
  const one = useContentsValue(firstContents, (read) => read.customBlocks(), NO_CUSTOM_BLOCKS)
  const two = useContentsValue(secondContents, (read) => read.customBlocks(), NO_CUSTOM_BLOCKS)
  const unsettledOne = useUnsettledCustomBlocks(firstContents)
  const unsettledTwo = useUnsettledCustomBlocks(secondContents)
  const nameOne = useWriterNames(first?.room ?? '', members, savers(one))
  const nameTwo = useWriterNames(second?.room ?? '', NOBODY, savers(two))
  return [...(first ? [{ ...first, entries: one, nameOf: nameOne, unsettled: unsettledOne }] : []), ...(second ? [{ ...second, entries: two, nameOf: nameTwo, unsettled: unsettledTwo }] : [])]
}

const NO_CUSTOM_BLOCKS: CustomBlockEntry[] = []

function useUnsettledCustomBlocks(contents: LocalCollection | null): ReadonlySet<string> {
  const conflicts = useContentsConflicts(contents)
  return useMemo(() => conflictedIn(conflicts, 'blocks'), [conflicts])
}

/** What the mark of a custom block in conflict says, and where it is settled. */
export const unsettledCustomBlockSaid = (label: string) => `Changed at the same time, each without seeing the other. What shows now stands until one is kept, from the conflicts of ${label} in the sidebar.`

/** The channel onto the collection blocks are saved to, as whoever is looking may change it. */
const contentsFor = (collectionCustomBlocks: CollectionCustomBlocksSource): LocalCollection => contentsOf(collectionCustomBlocks.list, { id: collectionCustomBlocks.collection, role: collectionCustomBlocks.canSave ? 'editor' : 'reader' })

const savers = (entries: CustomBlockEntry[]) => entries.flatMap((each) => (each.by === undefined ? [] : [each.by]))

// Says whether it was made: a change the person chose not to make was not.
function attempt(change: () => unknown): boolean {
  try {
    return change() !== false
  } catch (err) {
    told(err)
    return false
  }
}

function told(err: unknown): void {
  if (err instanceof NoRoom) throw err
  if (err instanceof OperationError) window.alert(`That cannot be done: ${err.reason}.`)
  else if (err instanceof RefusedChange) window.alert(`That cannot be done: ${err.message}.`)
  else throw err
}

/** As `attempt`, for a change that reaches a collection's list, which answers later. */
function attemptLater(change: () => Promise<unknown>): void {
  void change().catch(told)
}

/** Place a copy of a custom block with exactly the filling given, asking first where that loses what was changed in a copy it replaces. Says whether it was placed. */
function place(data: Channel, customBlock: CustomBlock, filling: Filling, at: { in?: string | null; from: From; make?: string[]; unwired?: true; replace?: string }): boolean {
  return changeAsking(data, [{ op: 'place_block', custom_block: customBlock, filling: exactFilling(customBlock, filling), ...at }], (consequences) => window.confirm(question(consequences))) !== null
}

const from = (collectionCustomBlocks: CollectionCustomBlocksSource, entry: CustomBlockEntry): From => ({ collection: collectionCustomBlocks.collection, block: entry.id, version: entry.version })

/** Who saved a block, as the collection recorded them: "you" for the person looking, and "Unknown" where nobody was recorded or that is not known yet. */
export function saverSaid(collectionCustomBlocks: Pick<CollectionCustomBlocks, 'me' | 'nameOf'> | undefined, by: string | undefined): string {
  if (by !== undefined && collectionCustomBlocks?.me !== undefined && by === collectionCustomBlocks.me) return 'you'
  return (collectionCustomBlocks?.nameOf ?? ((writer: string) => nameWriter(writer, {})))(by ?? UNKNOWN_WRITER)
}

/** That a custom block holds code, and who saved it, in a line. */
export const codeSaid = (collectionCustomBlocks: CollectionCustomBlocks, by: string | undefined) => `Contains code, saved to ${collectionCustomBlocks.label} by ${saverSaid(collectionCustomBlocks, by)}. It runs apart from the app and reaches only the tables it is wired to.`

/** A block lifted to be saved over a custom block, keeping what the custom block is called whatever the block itself is called. */
export function savedOver(lifted: CustomBlock, over: CustomBlockEntry, shown: string): CustomBlock {
  const called = calledAs(lifted, over.customBlock.name || shown)
  return { ...called, name: over.customBlock.name || called.name }
}

/**
 * What a block's ⋯ menu offers for saving it: a second copy beside it, saving
 * it to a collection, and saving it over the custom block it came from.
 */
export function SaveActions({ reach, block, shown, index, close }: { reach: Reach; block: Block; /** What the block is called where it has no name of its own. */ shown: string; index: number; close: () => void }) {
  const reachable = useContext(ReachableCustomBlocks)
  const { doc, data } = reach
  const origin = originOf(doc, block.id)
  const home = origin ? reachable.find((collectionCustomBlocks) => collectionCustomBlocks.collection === origin.collection && collectionCustomBlocks.canSave) : undefined
  const original = home?.entries.find((entry) => entry.id === origin!.block)
  const full = useRefusing()
  const run = (change: () => void) => {
    attempt(change)
    close()
  }
  const runLater = (change: () => Promise<void>) => {
    attemptLater(change)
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
      {reachable
        .filter((collectionCustomBlocks) => collectionCustomBlocks.canSave)
        .map((collectionCustomBlocks) => (
          <button
            key={collectionCustomBlocks.collection}
            type="button"
            {...addable(full, 'Save it to place in other documents. It is saved without data: each table and field it uses is filled in where it is placed')}
            onClick={() =>
              runLater(async () => {
                const { customBlock, wired, pieces } = liftBlock(doc, block.id)
                const [entry] = await contentsFor(collectionCustomBlocks).change([{ op: 'save_custom_block', block: calledAs(customBlock, shown) }])
                // This block is the first copy of what was just saved, so it can be saved over it later.
                data.change([{ op: 'set_origin', block: block.id, origin: { collection: collectionCustomBlocks.collection, block: entry!.id, version: entry!.version!, filling: wired, pieces } }])
              })
            }
          >
            Save to {collectionCustomBlocks.label}
          </button>
        ))}
      {home && original && origin && (
        <button
          type="button"
          {...addable(full, 'Replace the custom block with this one. Every copy placed from it then offers the newer version')}
          onClick={() =>
            runLater(async () => {
              if (!window.confirm(`Save this over “${original.customBlock.name}” in ${home.label}? Every copy placed from it will offer the newer version.`)) return
              const { customBlock, wired, pieces } = liftBlock(doc, block.id, origin.filling)
              const [entry] = await contentsFor(home).change([{ op: 'save_over_custom_block', custom_block: original.id, block: savedOver(customBlock, original, shown) }])
              data.change([{ op: 'set_origin', block: block.id, origin: { collection: home.collection, block: entry!.id, version: entry!.version!, filling: wired, pieces } }])
            })
          }
        >
          Save over “{original.customBlock.name}”
        </button>
      )}
    </>
  )
}

/** What is being placed while its slots are filled in. */
interface Asking {
  collectionCustomBlocks: CollectionCustomBlocks
  entry: CustomBlockEntry
}

/**
 * The custom blocks an add menu offers, under the collection each is saved to. One whose
 * slots the document fills by name is placed at once, and any other asks.
 */
export function CustomBlockOffers({ reach, holder, close, onAsk }: { reach: Reach; holder: string | null; close: () => void; onAsk: (asking: Asking) => void }) {
  const reachable = useContext(ReachableCustomBlocks)
  const [open, setOpen] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const { data, shown } = reach
  return (
    <>
      {reachable
        .filter((collectionCustomBlocks) => collectionCustomBlocks.entries.length > 0)
        .map((collectionCustomBlocks) => (
          <span key={collectionCustomBlocks.collection} className="menu__group">
            <button type="button" title="Custom blocks" aria-expanded={open === collectionCustomBlocks.collection} onClick={() => setOpen(open === collectionCustomBlocks.collection ? null : collectionCustomBlocks.collection)}>
              Custom blocks in {collectionCustomBlocks.label} <span aria-hidden="true">{open === collectionCustomBlocks.collection ? '▾' : '▸'}</span>
            </button>
            {open === collectionCustomBlocks.collection &&
              collectionCustomBlocks.entries.map((entry) => (
                <span key={entry.id} className="menu__template">
                  {renaming === entry.id ? (
                    <RenameInput
                      value={entry.customBlock.name}
                      label="Custom block name"
                      onDone={(next) => {
                        setRenaming(null)
                        if (next !== null) attemptLater(() => contentsFor(collectionCustomBlocks).change([{ op: 'change_custom_block', custom_block: entry.id, name: next }]))
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="menu__nested"
                      onClick={() => {
                        const filling = matchSlots(shown, entry.customBlock)
                        if (unfilled(shown, entry.customBlock, filling).length === 0) attempt(() => place(data, entry.customBlock, filling, { in: holder, from: from(collectionCustomBlocks, entry) }))
                        else onAsk({ collectionCustomBlocks, entry })
                        close()
                      }}
                    >
                      {entry.customBlock.name || 'Untitled'}
                      {collectionCustomBlocks.unsettled?.has(entry.id) && (
                        <span className="records__unsettled" title={unsettledCustomBlockSaid(collectionCustomBlocks.label)}>
                          <span aria-hidden="true">⚠</span> {UNSETTLED_WORDS}
                        </span>
                      )}
                      {hasCode(entry.customBlock) && (
                        <span className="menu__code" title={codeSaid(collectionCustomBlocks, entry.by)}>
                          code
                        </span>
                      )}
                    </button>
                  )}
                  {renaming !== entry.id && <CustomBlockActions collectionCustomBlocks={collectionCustomBlocks} entry={entry} onRename={() => setRenaming(entry.id)} />}
                </span>
              ))}
          </span>
        ))}
    </>
  )
}

/** Beside a custom block where it is offered, for someone who may change the collection it is saved to: renaming it and deleting it. */
export function CustomBlockActions({ collectionCustomBlocks, entry, onRename }: { collectionCustomBlocks: CollectionCustomBlocks; entry: CustomBlockEntry; onRename: () => void }) {
  if (!collectionCustomBlocks.canSave) return null
  return (
    <>
      <button type="button" className="menu__remove" title="Rename this custom block" aria-label={`Rename the custom block ${entry.customBlock.name || 'Untitled'}`} onClick={onRename}>
        ✎
      </button>
      <button
        type="button"
        className="menu__remove"
        title="Delete this custom block"
        aria-label={`Delete the custom block ${entry.customBlock.name || 'Untitled'}`}
        onClick={() => attemptLater(() => deleteCustomBlock(contentsFor(collectionCustomBlocks), entry, collectionCustomBlocks.label))}
      >
        ✕
      </button>
    </>
  )
}

/** The asking that follows choosing a custom block the document cannot fill by name. */
export function PlaceAsked({ reach, holder, asking, onDone }: { reach: Reach; holder: string | null; asking: Asking | null; onDone: () => void }) {
  const { data, shown } = reach
  if (!asking) return null
  const { collectionCustomBlocks, entry } = asking
  return (
    <FillSlots
      shown={shown}
      customBlock={entry.customBlock}
      start={matchSlots(shown, entry.customBlock)}
      action="Place"
      also={hasCode(entry.customBlock) ? codeSaid(collectionCustomBlocks, entry.by) : undefined}
      onCancel={onDone}
      onFilled={(filling, make) => {
        if (attempt(() => place(data, entry.customBlock, filling, { in: holder, from: from(collectionCustomBlocks, entry), make }))) onDone()
      }}
      onLacking={(filling, make) => {
        if (attempt(() => place(data, entry.customBlock, filling, { in: holder, from: from(collectionCustomBlocks, entry), make, unwired: true }))) onDone()
      }}
    />
  )
}

const NEW = '+'

/**
 * Filling the slots of a custom block: for each table it needs, a table of
 * the document or a new one, and under a table of the document a field for
 * each field it needs of it, or a new one.
 */
function FillSlots({
  shown,
  customBlock,
  start,
  action,
  note,
  also,
  onFilled,
  onLacking,
  onCancel,
}: {
  shown: Reading
  customBlock: CustomBlock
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
  const ready = customBlock.slots.every((slot) => make.includes(slot.id) || (filling[slot.id] !== undefined && slot.fields.every((field) => make.includes(field.id) || filling[field.id] !== undefined)))
  return (
    <div className="modal" onClick={onCancel}>
      <div
        className="modal__panel"
        role="dialog"
        aria-modal="true"
        aria-label={`What “${customBlock.name || 'Untitled'}” shows here`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      >
        <h2>What “{customBlock.name || 'Untitled'}” shows here</h2>
        <p className="modal__note">{note ?? 'It was saved without data. Choose the table and fields of this document that fill each place it had.'}</p>
        {also && <p className="modal__note">{also}</p>}
        {customBlock.slots.map((slot) => {
          const made = make.includes(slot.id)
          const table = filling[slot.id]
          return (
            <fieldset key={slot.id} className="slots__table">
              <label>
                <span>{slot.name || 'A table'}</span>
                <select value={made ? NEW : (table ?? '')} aria-label={`Table for ${slot.name || 'a table'}`} onChange={(event) => pickTable(slot, event.target.value)} autoFocus={slot === customBlock.slots[0]}>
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
 * On a copy placed from a custom block that has been saved over since: the
 * offer of the newer one, which takes the copy's place wired as the copy was.
 */
export function NewerNotice({ reach, block }: { reach: Reach; block: Block }) {
  const reachable = useContext(ReachableCustomBlocks)
  const [asking, setAsking] = useState(false)
  const full = useRefusing()
  const { doc, data, shown } = reach
  const origin = originOf(doc, block.id)
  const collectionCustomBlocks = origin ? reachable.find((each) => each.collection === origin.collection) : undefined
  const newer = collectionCustomBlocks ? newerFor(origin, collectionCustomBlocks.collection, collectionCustomBlocks.entries) : null
  if (!origin || !collectionCustomBlocks || !newer) return null
  const start = { ...matchSlots(shown, newer.customBlock), ...origin.filling }
  const take = (filling: Filling, make: string[] = []) => attempt(() => shown.block(block.id) && place(data, newer.customBlock, filling, { replace: block.id, from: from(collectionCustomBlocks, newer), make }))
  return (
    <p className="blocks__newer">
      Newer version available
      <button
        type="button"
        className="button"
        {...addable(full, `“${newer.customBlock.name || 'Untitled'}” in ${collectionCustomBlocks.label} was saved again after this copy was placed`)}
        onClick={() => {
          if (unfilled(shown, newer.customBlock, start).length > 0) setAsking(true)
          else take(start)
        }}
      >
        Take it
      </button>
      {asking && (
        <FillSlots
          shown={shown}
          customBlock={newer.customBlock}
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
 * for a copy of a custom block the way to wire it, which places the custom
 * block again where the copy stands.
 */
export function LackingNotice({ reach, block }: { reach: Reach; block: Block }) {
  const reachable = useContext(ReachableCustomBlocks)
  const [asking, setAsking] = useState(false)
  const { doc, data, shown } = reach
  const lacking = shown.lacking(block.id)
  if (lacking.length === 0) return null
  const copy = copyOf(doc, block.id)
  const collectionCustomBlocks = copy?.origin.lacking ? reachable.find((each) => each.collection === copy.origin.collection) : undefined
  const entry = collectionCustomBlocks?.entries.find((each) => each.id === copy!.origin.block)
  return (
    <p className="blocks__lacking" role="note">
      It shows nothing until it is wired: it lacks {lackingSaid(lacking)}.
      {copy && collectionCustomBlocks && entry ? (
        <button type="button" className="button" title={`Choose what fills each place “${entry.customBlock.name || 'Untitled'}” has, in this document`} onClick={() => setAsking(true)}>
          Wire it
        </button>
      ) : (
        ' Choose what it shows below, or delete it.'
      )}
      {asking && copy && collectionCustomBlocks && entry && (
        <FillSlots
          shown={shown}
          customBlock={entry.customBlock}
          start={{ ...matchSlots(shown, entry.customBlock), ...copy.origin.filling }}
          action="Wire"
          note="Choose the table and fields of this document that fill each place it has. The copy is placed again, wired."
          onCancel={() => setAsking(false)}
          onFilled={(filling, make) => {
            if (attempt(() => shown.block(copy.root) && place(data, entry.customBlock, filling, { replace: copy.root, from: from(collectionCustomBlocks, entry), make }))) setAsking(false)
          }}
        />
      )}
    </p>
  )
}

/**
 * On a copy of a custom block that holds a coded block: that it contains code
 * and who saved it. Left out only where the person looking is recorded saving
 * that code themselves. It asks nothing, since what the code can reach is
 * already bounded.
 */
export function CodeNotice({ reach, block }: { reach: Reach; block: Block }) {
  const reachable = useContext(ReachableCustomBlocks)
  const origin = originOf(reach.doc, block.id)
  if (!origin || !origin.pieces.some((piece) => reach.shown.block(piece)?.kind === 'code')) return null
  const collectionCustomBlocks = origin.collection === '' ? undefined : reachable.find((each) => each.collection === origin.collection)
  if (collectionCustomBlocks && codeSavedBy((id) => reach.shown.block(id), origin, collectionCustomBlocks.entries, collectionCustomBlocks.me)) return null
  return (
    <p className="blocks__code" role="note">
      Contains code, saved{collectionCustomBlocks ? ` to ${collectionCustomBlocks.label}` : ''} by {saverSaid(collectionCustomBlocks, collectionCustomBlocks ? saverOf(origin, collectionCustomBlocks.entries) : undefined)}. It runs apart from the app and reaches only the tables it is wired to.
    </p>
  )
}
