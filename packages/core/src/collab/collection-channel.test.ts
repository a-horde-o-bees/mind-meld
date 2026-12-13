import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changeAsking, localCollection, type Beyond } from './collection-channel'
import { contentsWhatIf, copyTitle, makeContents, READ_ONLY_COLLECTION, TITLE_MOST, type CollectionChange } from './contents'
import { NeedsAccepting, OperationError } from './operations'
import type { CustomBlock } from './custom-blocks'
import { TEMPLATES } from './templates'

const SAVED: CustomBlock = { name: 'Board', blocks: [{ id: 'b1', in: null, block: { kind: 'text', name: 'Board' } }], slots: [] }

/** A collection's list with what lies beyond it recorded in the order it was reached. */
function collection(options: { role?: 'editor' | 'reader'; refuse?: string; tooLarge?: boolean } = {}) {
  const doc = new Y.Doc()
  const reached: string[] = []
  const filled = new Map<string, Record<string, unknown>>()
  const fill = (id: string, starting: Record<string, unknown>) => {
    reached.push(`fill ${id}`)
    filled.set(id, starting)
  }
  const beyond: Beyond = {
    register: async (id) => {
      reached.push(`register ${id}`)
      if (options.refuse) throw new Error(options.refuse)
    },
    copy: async (source) => {
      reached.push(`copy ${source}`)
      if (options.tooLarge) throw new Error('too large')
      return Y.encodeStateAsUpdate(new Y.Doc())
    },
    template: async (source) => {
      reached.push(`template ${source}`)
      return { structure: '{"fields":{}}', base: 'list' }
    },
    fill: {
      template: async (id, template) => fill(id, { template }),
      structure: async (id, structure) => fill(id, { structure }),
      contents: async (id, contents) => fill(id, { contents }),
    },
    remove: async (id) => {
      reached.push(`remove ${id}`)
    },
  }
  const data = localCollection(doc, { role: options.role, writer: 'u1', beyond })
  return { doc, data, reached, filled }
}

async function refusal(made: Promise<unknown>): Promise<OperationError> {
  const err = await made.then(
    () => null,
    (thrown: unknown) => thrown,
  )
  expect(err).toBeInstanceOf(OperationError)
  return err as OperationError
}

describe("a collection's channel", () => {
  it('makes a list of changes all or none: the first that cannot be made leaves the list exactly as it was', async () => {
    const { doc, data } = collection()
    const [made] = await data.change([{ op: 'add_document', title: 'Groceries' }])
    const before = Y.encodeStateAsUpdate(doc)
    const refused = await refusal(
      data.change([
        { op: 'change_document', document: made!.id, title: 'Shopping' },
        { op: 'add_folder', title: 'Home' },
        { op: 'change_document', document: 'gone', title: 'Nothing' },
      ]),
    )
    expect(refused.message).toBe('change 2 (change_document): There is no document gone in this collection.')
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(data.documents().map((each) => each.title)).toEqual(['Groceries'])
    expect(data.folders()).toEqual([])
  })

  it('says why a change is refused, in words a person and an agent can both be given', async () => {
    const { data } = collection()
    const [doc, outer, inner] = await data.change([
      { op: 'add_document', title: 'Groceries' },
      { op: 'add_folder', title: 'Home', as: 'home' },
      { op: 'add_folder', title: 'Weekly', in: '@home' },
    ])
    const reasons = async (change: CollectionChange) => (await refusal(data.change([change]))).reason
    expect(await reasons({ op: 'move_document', document: 'gone' })).toBe('There is no document gone in this collection.')
    expect(await reasons({ op: 'change_folder', folder: 'gone', title: 'x' })).toBe('There is no folder gone in this collection.')
    expect(await reasons({ op: 'delete_custom_template', custom_template: 'gone' })).toBe('There is no custom template gone in this collection.')
    expect(await reasons({ op: 'delete_custom_block', custom_block: 'gone' })).toBe('There is no custom block gone in this collection.')
    expect(await reasons({ op: 'change_document', document: doc!.id, title: '   ' })).toBe(`A title is 1 to ${TITLE_MOST} characters.`)
    expect(await reasons({ op: 'change_document', document: doc!.id, title: 'x'.repeat(TITLE_MOST + 1) })).toBe(`A title is 1 to ${TITLE_MOST} characters.`)
    expect(await reasons({ op: 'add_folder', title: '' })).toBe(`A title is 1 to ${TITLE_MOST} characters.`)
    expect(await reasons({ op: 'move_folder', folder: outer!.id, in: inner!.id })).toBe('A folder cannot be moved inside itself or a folder inside it.')
    expect(await reasons({ op: 'move_folder', folder: outer!.id, in: outer!.id })).toBe('A folder cannot be moved inside itself or a folder inside it.')
    await data.change([{ op: 'change_document', document: doc!.id, title: ` ${'x'.repeat(TITLE_MOST)} ` }])
    expect(data.document(doc!.id)!.title).toBe('x'.repeat(TITLE_MOST))
  })

  it("refuses a reader's change, saying the account can only read the collection, and answers a what-if the same", async () => {
    const { doc, data, reached } = collection({ role: 'reader' })
    const before = Y.encodeStateAsUpdate(doc)
    const refused = await refusal(data.change([{ op: 'add_folder', title: 'Home' }]))
    expect(refused.reason).toBe(READ_ONLY_COLLECTION)
    expect(refused.message).toBe('This account can only read that collection.')
    expect(await data.whatIf([{ op: 'add_folder', title: 'Home' }])).toEqual({ would: 'refuse', message: READ_ONLY_COLLECTION, reason: READ_ONLY_COLLECTION })
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(reached).toEqual([])
  })

  it('names what a change creates with `as`, for a later change of the same list to refer to as `@name`', async () => {
    const { data } = collection()
    const created = await data.change([
      { op: 'add_folder', title: 'Trips', as: 'trips' },
      { op: 'add_document', title: 'Packing', in: '@trips', as: 'packing' },
      { op: 'move_document', document: '@packing', index: 0 },
    ])
    expect(created).toEqual([
      { change: 0, as: 'trips', id: expect.any(String) },
      { change: 1, as: 'packing', id: expect.any(String) },
    ])
    expect(data.document(created[1]!.id)).toMatchObject({ title: 'Packing', folder: created[0]!.id, createdBy: 'u1' })
  })

  it('answers what a list would do in the shapes a document’s what-if does, with nothing made here or beyond', async () => {
    const { doc, data, reached } = collection()
    const [listed] = await data.change([{ op: 'add_document', title: 'Groceries' }])
    reached.length = 0
    const before = Y.encodeStateAsUpdate(doc)
    expect(await data.whatIf([{ op: 'add_document', title: 'More', as: 'more', template: 'tasks' }])).toEqual({ would: 'go_through', created: [{ change: 0, as: 'more', id: expect.any(String) }] })
    expect(await data.whatIf([{ op: 'move_document', document: listed!.id, index: 0 }])).toEqual({ would: 'change_nothing' })
    expect(await data.whatIf([{ op: 'change_document', document: 'gone', title: 'x' }])).toEqual({
      would: 'refuse',
      message: 'change 0 (change_document): There is no document gone in this collection.',
      reason: 'There is no document gone in this collection.',
    })
    expect(await data.whatIf([{ op: 'delete_document', document: listed!.id }])).toMatchObject({
      would: 'need_accepting',
      consequences: [{ change: 0, op: 'delete_document', of: { kind: 'document', id: listed!.id, name: 'Groceries' } }],
    })
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(reached).toEqual([])
  })

  it('refuses to delete a document, a custom template or a custom block until the same list is sent accepting what goes, and removes a deleted document’s storage once it is unlisted', async () => {
    const { data, reached } = collection()
    const [listed] = await data.change([{ op: 'add_document', title: 'Groceries' }])
    const [template, customBlock] = await data.change([
      { op: 'save_custom_template', document: listed!.id, title: 'Shopping' },
      { op: 'save_custom_block', block: SAVED },
    ])
    const deleting: CollectionChange[] = [
      { op: 'delete_document', document: listed!.id },
      { op: 'delete_custom_template', custom_template: template!.id },
      { op: 'delete_custom_block', custom_block: customBlock!.id },
    ]
    reached.length = 0
    const held = await data.change(deleting).catch((err: unknown) => err)
    expect(held).toBeInstanceOf(NeedsAccepting)
    expect((held as NeedsAccepting).consequences).toEqual([
      { change: 0, op: 'delete_document', of: { kind: 'document', id: listed!.id, name: 'Groceries' } },
      { change: 1, op: 'delete_custom_template', of: { kind: 'template', id: template!.id, name: 'Shopping' } },
      { change: 2, op: 'delete_custom_block', of: { kind: 'custom block', id: customBlock!.id, name: 'Board' } },
    ])
    expect((held as NeedsAccepting).reason).toBe(
      'deleting the document “Groceries”: everything in it is deleted with it, for good. deleting the template “Shopping”: documents made from it stay. deleting the custom block “Board”: copies already placed stay',
    )
    expect(data.documents()).toHaveLength(1)
    expect(reached).toEqual([])

    expect(await changeAsking(data, deleting, () => false)).toBeNull()
    expect([data.documents().length, data.templates().length, data.customBlocks().length]).toEqual([1, 1, 1])

    await changeAsking(data, deleting, () => true)
    expect([data.documents().length, data.templates().length, data.customBlocks().length]).toEqual([0, 0, 0])
    expect(reached).toEqual([`remove ${listed!.id}`])
  })

  it('deletes a folder without asking, moving what was inside it up to where it was', async () => {
    const { data } = collection()
    const [outer, inner, listed] = await data.change([
      { op: 'add_folder', title: 'Home', as: 'home' },
      { op: 'add_folder', title: 'Weekly', in: '@home', as: 'weekly' },
      { op: 'add_document', title: 'Chores', in: '@weekly' },
    ])
    await data.change([{ op: 'delete_folder', folder: inner!.id }])
    expect(data.folders().map((each) => each.id)).toEqual([outer!.id])
    expect(data.document(listed!.id)!.folder).toBe(outer!.id)
  })

  it('takes a position as an index and stores it as a fractional order key, so moves made apart both keep every item', async () => {
    const { doc, data } = collection()
    const created = await data.change([
      { op: 'add_document', title: 'A' },
      { op: 'add_document', title: 'B' },
      { op: 'add_document', title: 'C' },
    ])
    const [a, b, c] = created.map((each) => each.id)
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const there = localCollection(other, { writer: 'u2' })
    await data.change([{ op: 'move_document', document: c!, index: 0 }])
    await there.change([{ op: 'move_document', document: a!, index: 2 }])
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    expect(data.documents().map((each) => each.title)).toEqual(['C', 'B', 'A'])
    expect(there.documents().map((each) => each.title)).toEqual(['C', 'B', 'A'])
    expect(data.documents().every((each) => typeof each.order === 'string' && each.order !== '')).toBe(true)
    expect(new Set(data.documents().map((each) => each.id))).toEqual(new Set([a, b, c]))
  })

  it('finds whatever the list alone refuses before anything beyond it is touched, so nothing is registered, read or written', async () => {
    const { doc, data, reached } = collection()
    const before = Y.encodeStateAsUpdate(doc)
    await refusal(
      data.change([
        { op: 'add_document', title: 'Copy', copy_of: 'elsewhere' },
        { op: 'add_document', title: 'New', template: 'tasks' },
        { op: 'add_folder', title: '' },
      ]),
    )
    expect(reached).toEqual([])
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  it('reads what a copy starts from before registering it, and lists and fills each new document only once its collection takes it', async () => {
    const { data, reached, filled } = collection()
    const [copy, made] = await data.change([
      { op: 'add_document', title: 'Groceries copy', copy_of: 'elsewhere', icon: '🛒' },
      { op: 'add_document', template: 'tasks' },
    ])
    expect(reached).toEqual([`copy elsewhere`, `register ${copy!.id}`, `register ${made!.id}`, `fill ${copy!.id}`, `fill ${made!.id}`])
    expect(filled.get(made!.id)).toEqual({ template: 'tasks' })
    expect(filled.get(copy!.id)).toHaveProperty('contents')
    expect(data.document(made!.id)).toMatchObject({ title: 'New task list', icon: '✅', base: 'tree' })
    expect(data.document(copy!.id)).toMatchObject({ title: 'Groceries copy', icon: '🛒' })
  })

  it('lists nothing when a new document’s collection refuses it, or a copy cannot be read', async () => {
    const refused = collection({ refuse: 'This collection has no room for another document.' })
    await expect(refused.data.change([{ op: 'add_document', title: 'One more' }])).rejects.toEqual(new Error('This collection has no room for another document.'))
    expect(refused.data.documents()).toEqual([])
    expect(refused.reached.filter((each) => each.startsWith('fill'))).toEqual([])

    const large = collection({ tooLarge: true })
    await expect(large.data.change([{ op: 'add_document', title: 'Copy', copy_of: 'elsewhere' }])).rejects.toEqual(new Error('too large'))
    expect(large.data.documents()).toEqual([])
    expect(large.reached).toEqual(['copy elsewhere'])
  })

  it('calls a copy by its title and " copy", cutting a long title short so the copy is never refused for its length', async () => {
    const { data } = collection()
    const long = 'x'.repeat(TITLE_MOST)
    const [listed] = await data.change([{ op: 'add_document', title: long }])
    const [copy] = await data.change([{ op: 'add_document', copy_of: listed!.id }])
    const called = data.document(copy!.id)!.title
    expect(called).toBe(`${'x'.repeat(TITLE_MOST - ' copy'.length)} copy`)
    expect(called).toHaveLength(TITLE_MOST)
    expect(copyTitle(long)).toBe(called)
    expect(copyTitle('Groceries')).toBe('Groceries copy')
    expect(copyTitle('')).toBe('Untitled copy')
  })

  it('takes back the documents it registered when a later one of the same list is refused, and lists none of them', async () => {
    const doc = new Y.Doc()
    const reached: string[] = []
    const data = localCollection(doc, {
      beyond: {
        register: async (id) => {
          if (reached.some((each) => each.startsWith('register'))) throw new Error('no room')
          reached.push(`register ${id}`)
        },
        remove: async (id) => {
          reached.push(`remove ${id}`)
        },
      },
    })
    await expect(data.change([{ op: 'add_document', title: 'One' }, { op: 'add_document', title: 'Two' }])).rejects.toEqual(new Error('no room'))
    const first = reached[0]!.slice('register '.length)
    expect(reached).toEqual([`register ${first}`, `remove ${first}`])
    expect(data.documents()).toEqual([])
  })

  it('makes a document from a custom template saved to the collection, given its id as template, with that template’s structure', async () => {
    const { data, filled } = collection()
    const [listed] = await data.change([{ op: 'add_document', title: 'Groceries' }])
    const [template, made] = await data.change([
      { op: 'save_custom_template', document: listed!.id, as: 'shopping' },
      { op: 'add_document', template: '@shopping' },
    ])
    expect((await refusal(data.change([{ op: 'add_document', title: 'New', as: 'new' }, { op: 'save_custom_template', document: '@new' }]))).reason).toBe('A document made in the same list holds nothing yet.')
    expect(data.templates()).toMatchObject([{ id: template!.id, title: 'Groceries', base: 'list', structure: '{"fields":{}}' }])
    expect(filled.get(made!.id)).toEqual({ structure: '{"fields":{}}' })
    const [again] = await data.change([{ op: 'add_document', template: template!.id }])
    expect(filled.get(again!.id)).toEqual({ structure: '{"fields":{}}' })
    expect(data.document(again!.id)).toMatchObject({ title: 'Groceries', base: 'list' })
  })

  it('makes a document from a system template, given its key as template', async () => {
    const { data, filled } = collection()
    const [made] = await data.change([{ op: 'add_document', template: 'list' }])
    expect(filled.get(made!.id)).toEqual({ template: 'list' })
    expect(data.document(made!.id)).toMatchObject({ title: TEMPLATES.find((each) => each.key === 'list')!.title, base: 'list' })
  })

  it('takes a system template’s key over a custom template that has the same id', async () => {
    const { doc, data, filled } = collection()
    const [listed] = await data.change([{ op: 'add_document', title: 'Groceries' }])
    makeContents(doc, [{ op: 'save_custom_template', document: listed!.id, title: 'Mine' }], { steps: [{ id: 'tasks', structure: '{"fields":{}}' }] })
    expect(data.templates().map((each) => each.id)).toEqual(['tasks'])
    const [made] = await data.change([{ op: 'add_document', template: 'tasks' }])
    expect(filled.get(made!.id)).toEqual({ template: 'tasks' })
    expect(data.document(made!.id)).toMatchObject({ title: 'New task list' })
  })

  it('refuses a template that is neither a system template nor a custom one of this collection, whole, with nothing registered, listed or filled', async () => {
    const elsewhere = collection()
    const [source] = await elsewhere.data.change([{ op: 'add_document', title: 'Groceries' }])
    const [theirs] = await elsewhere.data.change([{ op: 'save_custom_template', document: source!.id }])
    const { doc, data, reached } = collection()
    const before = Y.encodeStateAsUpdate(doc)
    for (const template of ['nope', theirs!.id, '@unnamed']) {
      const why = `There is no template ${template} in this collection: give one of ${TEMPLATES.map((each) => each.key).join(', ')}, or the id of a custom template saved to it.`
      const refused = await refusal(data.change([{ op: 'add_document', title: 'First' }, { op: 'add_document', template }]))
      expect(refused.message).toBe(`change 1 (add_document): ${why}`)
      expect(await data.whatIf([{ op: 'add_document', template }])).toEqual({ would: 'refuse', message: `change 0 (add_document): ${why}`, reason: why })
    }
    expect(reached).toEqual([])
    expect(data.documents()).toEqual([])
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  it('refuses saved_template, saying a custom template is given as template', async () => {
    const { data, reached } = collection()
    const [listed] = await data.change([{ op: 'add_document', title: 'Groceries' }])
    const [template] = await data.change([{ op: 'save_custom_template', document: listed!.id }])
    reached.length = 0
    const change = { op: 'add_document', saved_template: template!.id } as unknown as CollectionChange
    expect((await refusal(data.change([change]))).reason).toBe('"saved_template" is not taken: give a custom template’s id as "template".')
    expect(await data.whatIf([change])).toMatchObject({ would: 'refuse', reason: '"saved_template" is not taken: give a custom template’s id as "template".' })
    expect(reached).toEqual([])
    expect(data.documents().map((each) => each.title)).toEqual(['Groceries'])
  })

  it('saves a block, saves over it with a new version and answers each version', async () => {
    const { data } = collection()
    const [customBlock] = await data.change([{ op: 'save_custom_block', block: SAVED }])
    const [over] = await data.change([{ op: 'save_over_custom_block', custom_block: customBlock!.id, block: { ...SAVED, name: 'Board two' } }])
    expect(over).toEqual({ change: 0, id: customBlock!.id, version: expect.any(String) })
    expect(over!.version).not.toBe(customBlock!.version)
    expect(data.customBlocks()).toMatchObject([{ id: customBlock!.id, version: over!.version, name: 'Board two' }])
    expect((await refusal(data.change([{ op: 'save_custom_block', block: { name: 'nothing' } as unknown as CustomBlock }]))).reason).toBe('"block" is not a custom block.')
  })

  it('renames a custom block, trimmed, keeping its version, and changes nothing renaming it to the name it has', async () => {
    const { doc, data } = collection()
    const [customBlock] = await data.change([{ op: 'save_custom_block', block: SAVED }])
    expect(await data.change([{ op: 'change_custom_block', custom_block: customBlock!.id, name: '  Kanban ' }])).toEqual([])
    const { name: _name, ...held } = SAVED
    expect(data.customBlocks()).toMatchObject([{ id: customBlock!.id, version: customBlock!.version, name: 'Kanban', customBlock: held }])
    expect(await data.whatIf([{ op: 'change_custom_block', custom_block: customBlock!.id, name: 'Kanban' }])).toEqual({ would: 'change_nothing' })
    const reasons = async (change: CollectionChange) => (await refusal(data.change([change]))).reason
    expect(await reasons({ op: 'change_custom_block', custom_block: 'gone', name: 'Kanban' })).toBe('There is no custom block gone in this collection.')
    expect(await reasons({ op: 'change_custom_block', custom_block: customBlock!.id, name: ' ' })).toBe(`A name is 1 to ${TITLE_MOST} characters.`)
    expect(await reasons({ op: 'change_custom_block', custom_block: customBlock!.id, name: 'x'.repeat(TITLE_MOST + 1) })).toBe(`A name is 1 to ${TITLE_MOST} characters.`)
    const reader = localCollection(doc, { role: 'reader' })
    expect((await refusal(reader.change([{ op: 'change_custom_block', custom_block: customBlock!.id, name: 'Board' }]))).reason).toBe(READ_ONLY_COLLECTION)
    expect(data.customBlocks()[0]!.name).toBe('Kanban')
  })

  it('refuses a change that needs what whoever built the channel does not offer, before anything is made', async () => {
    const doc = new Y.Doc()
    const data = localCollection(doc, { beyond: {} })
    expect((await refusal(data.change([{ op: 'add_document', title: 'Copy', copy_of: 'elsewhere' }]))).reason).toBe('Copying a document is not offered here.')
    expect((await refusal(data.change([{ op: 'add_document', template: 'tasks' }]))).reason).toBe('Making a document with starting contents is not offered here.')
    expect(data.documents()).toEqual([])
    const [empty] = await data.change([{ op: 'add_document', title: 'Empty' }])
    expect(data.documents().map((each) => each.title)).toEqual(['Empty'])
    expect((await refusal(data.change([{ op: 'delete_document', document: empty!.id }], { confirm: true }))).reason).toBe('Deleting a document is not offered here.')
    expect(await data.whatIf([{ op: 'delete_document', document: empty!.id }])).toMatchObject({ would: 'refuse', reason: 'Deleting a document is not offered here.' })
    expect(data.documents().map((each) => each.title)).toEqual(['Empty'])
  })
})

describe("making a list of changes in a collection's list", () => {
  it('refuses a custom template whose structure was not read, while a what-if stands one in', () => {
    const doc = new Y.Doc()
    const [listed] = makeContents(doc, [{ op: 'add_document', title: 'Groceries' }])
    expect(contentsWhatIf(doc, [{ op: 'save_custom_template', document: listed!.id }])).toMatchObject({ would: 'go_through' })
    expect(() => makeContents(doc, [{ op: 'save_custom_template', document: listed!.id }])).toThrow('was not read')
  })
})
