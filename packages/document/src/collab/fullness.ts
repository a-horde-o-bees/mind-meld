import * as Y from 'yjs'

const MB = 1024 * 1024

/**
 * What one document's contents may take, encoded as a whole. A device and a
 * room both hold the whole document in memory and encode all of it to load a
 * copy, so this bounds that work. Its history counts only toward the
 * collection's storage.
 *
 * Set, with the backstop, by what a room's isolate holds: 128 MB. A document
 * of many short records takes the most memory for its encoded size, and with
 * one at its backstop a room still fits the heaviest thing it does, building
 * a second copy of the document beside its own (`History.mend`, and finding
 * where a late change was written); at larger numbers it does not.
 */
export const DOCUMENT_LIMIT = 4 * MB

/**
 * How far past its limit a room lets a document grow. Devices that each
 * stayed within the limit while apart can together pass it, and every one of
 * their changes is kept up to here; past it a room takes only removals. A room
 * must still wake with a document this large and take those removals, so it
 * is held to what an isolate holds as the limit is.
 */
export const DOCUMENT_BACKSTOP = 5 * MB

/** Why a change other than a removal is refused while the document is full, in the words a person and an agent are both given. */
export const DOCUMENT_FULL = `This document is full: it holds ${DOCUMENT_LIMIT / MB} MB, the most one document can. Remove something from it to make room.`

/** Why a change that would itself take the document past its limit is refused. */
export const CHANGE_TOO_LARGE = `This change is too large for this document: it would take it past ${DOCUMENT_LIMIT / MB} MB, the most one document can hold. Make a smaller change, or remove something from the document to make room.`

/** Why a copy of a document past its limit is not made: making a document with its starting contents is no change to it, so the channel never sees it. */
export const COPY_TOO_LARGE = `This document holds more than ${DOCUMENT_LIMIT / MB} MB, the most one document can, so a copy of it cannot be made. Remove something from it first.`

/** How full a document is. */
export interface Fullness {
  /** What its contents take, encoded. */
  bytes: number
  limit: number
  /** At or past its limit, where it takes only removals. */
  full: boolean
}

/**
 * What a document's contents take, encoded, kept cheaply: encoding a document of
 * many short records near its limit takes about 50 ms in Node, so this keeps a bound the
 * contents do not pass, give or take a few bytes: the last measure and the bytes of every change since,
 * and encodes again only when the bound cannot answer the question asked.
 */
export class DocumentSize {
  /** The last exact measure, and the bytes of the changes taken since. Null until first measured. */
  private measured: { bytes: number; since: number } | null = null

  constructor(private readonly doc: Y.Doc) {
    doc.on('update', (update: Uint8Array) => {
      if (this.measured) this.measured.since += update.byteLength
    })
    // An empty document is measured for nothing, and its bound then holds from its first change.
    if (doc.store.clients.size === 0) this.learn(Y.encodeStateAsUpdate(doc).byteLength)
  }

  /** What the contents take at most, give or take a few bytes. Unbounded until first measured. */
  bound(): number {
    return this.measured ? this.measured.bytes + this.measured.since : Number.POSITIVE_INFINITY
  }

  /** What the contents take, when nothing changed since the last measure. Never encodes, so it can be asked while a transaction is open. */
  known(): number | null {
    return this.measured && this.measured.since === 0 ? this.measured.bytes : null
  }

  /** What the contents take now, encoding them when anything changed since the last measure. */
  exact(): number {
    if (!this.measured || this.measured.since > 0) this.learn(Y.encodeStateAsUpdate(this.doc).byteLength)
    return this.measured!.bytes
  }

  /** Take an exact measure made elsewhere, of the document as it is now. */
  learn(bytes: number): void {
    this.measured = { bytes, since: 0 }
  }

  /**
   * Take the bytes of the changes a document was loaded from before this was
   * asked for, which its contents do not pass, give or take a few bytes, as
   * the bound until it is first measured.
   */
  loadedFrom(bytes: number): void {
    this.measured ??= { bytes: 0, since: bytes }
  }

  /** Whether the contents take at least `bytes`. Never said on a bound alone. */
  reaches(bytes: number): boolean {
    return this.bound() >= bytes && this.exact() >= bytes
  }

  /** Whether `added` more bytes would take the contents past `bytes`. */
  wouldPass(added: number, bytes: number): boolean {
    return this.bound() + added > bytes && this.exact() + added > bytes
  }

  fullness(): Fullness {
    const full = this.reaches(DOCUMENT_LIMIT)
    return { bytes: this.exact(), limit: DOCUMENT_LIMIT, full }
  }
}

const sizes = new WeakMap<Y.Doc, DocumentSize>()

/**
 * The size of a document, one for each document, shared by whatever asks.
 * Asked first while the document is empty, as a device and a room do as they
 * open it, it never encodes the document until a bound reaches what is asked.
 */
export function sizeOf(doc: Y.Doc): DocumentSize {
  let size = sizes.get(doc)
  if (!size) {
    size = new DocumentSize(doc)
    sizes.set(doc, size)
  }
  return size
}

/**
 * Whether an update makes no change but removals: it carries no new items,
 * only a record of what it deletes. Read from the update's first number, the
 * count of writers whose items it carries, so it costs nothing at any size.
 */
export function removesOnly(update: Uint8Array): boolean {
  return update.length > 0 && update[0] === 0
}
