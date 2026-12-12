import type * as Y from 'yjs'

/**
 * The numbers a room writes its own changes under: one for each writer it
 * writes as (each person's agent, an agent for nobody, and the room's own
 * conflict entries), so each has one writer and the history, which records a new
 * writer under a number each time the writer under it changes, keeps one for it.
 *
 * A number is minted the first time a writer writes in a wake and kept only
 * while the room is awake. A number continues its own clock, and this
 * document holds everything written under it for as long as it is awake; a
 * number kept across sleeps could start again from a clock the room lost with
 * an unsaved change that open copies already hold.
 */
export class RoomWriters {
  private readonly numbers = new Map<string, number>()

  /** `used` says whether a number has ever written in this document, in a wake the document no longer remembers. */
  constructor(
    private readonly doc: Y.Doc,
    private readonly used: (client: number) => boolean,
  ) {}

  /**
   * Write each change the room makes itself under its writer's number. A
   * change that arrives from a copy keeps the number it was written under.
   */
  watch(writerOf: (origin: unknown) => string): void {
    this.doc.on('beforeTransaction', (tr: Y.Transaction) => {
      if (tr.local) this.doc.clientID = this.numberOf(writerOf(tr.origin))
    })
  }

  /** The number `writer` writes under in this wake. */
  numberOf(writer: string): number {
    const known = this.numbers.get(writer)
    if (known !== undefined) return known
    const taken = new Set(this.numbers.values())
    let client: number
    do client = crypto.getRandomValues(new Uint32Array(1))[0]!
    while (client === 0 || taken.has(client) || this.doc.store.clients.has(client) || this.used(client))
    this.numbers.set(writer, client)
    return client
  }
}
