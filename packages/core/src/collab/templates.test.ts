import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, blockText, blocksIn, changeBlock, getBlock, hasStructure, listBlocks, missingBlocks, openingBlocks, openingName, openingOn } from './blocks'
import { addField, addRecord, addTable, getField, inTable, listChoices, listFields, listRecords, listTables, nameField, referringFields, richText, setValue } from './records'
import { BASIC, TEMPLATES, applyTemplateStructure, applyTemplate, groupTemplates, iconAfter, inferBase, readTemplateStructure, seedCopy } from './templates'
import * as things from './things'
import { fragmentText } from './rich-text'
import { DEFAULT_ICONS, type SavedTemplate } from './collection-list'

describe('templates', () => {
  it('gives every template its own icon and a name for the new document', () => {
    expect(new Set(TEMPLATES.map((template) => template.icon)).size).toBe(TEMPLATES.length)
    expect(TEMPLATES.every((template) => template.title.trim() !== '')).toBe(true)
  })

  it('leaves no template without a block to open on, so a new document is never undefined and its structure can always be changed', () => {
    for (const template of TEMPLATES) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      expect(openingOn(doc, null), template.key).not.toBeNull()
      expect(hasStructure(doc), template.key).toBe(true)
      expect(missingBlocks(doc), template.key).toEqual([])
    }
  })

  it.each(TEMPLATES)('$label adds its fields in order', (template) => {
    const doc = new Y.Doc()
    applyTemplate(doc, template)
    const under = (parent: string | null) => template.fields.filter((field) => (field.parent ?? null) === parent).map((field) => field.name)
    expect(listFields(doc).map((field) => field.name)).toEqual(under(null))
    for (const table of template.tables ?? []) expect(listFields(doc, table.id).map((field) => field.name)).toEqual(under(table.id))
    for (const field of template.fields) {
      expect(listChoices(doc, field.id).map((choice) => choice.name)).toEqual(field.choices ?? [])
    }
  })

  it('combines into one set of fields when two devices apply it to the same empty document', () => {
    const template = TEMPLATES.find((each) => each.key === 'tasks')!
    const a = new Y.Doc()
    const b = new Y.Doc()
    applyTemplate(a, template)
    applyTemplate(b, template)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    for (const doc of [a, b]) {
      expect(listTables(doc).map((table) => table.name)).toEqual(['Tasks'])
      expect(listFields(doc, 't-tasks').map((field) => field.name)).toEqual(template.fields.map((field) => field.name))
      expect(listChoices(doc, 't-status')).toHaveLength(4)
      expect(listBlocks(doc).map((block) => block.id).sort()).toEqual(template.blocks.map((each) => each.id).sort())
      expect(blocksIn(doc, 'task').map((block) => block.id)).toEqual(template.blocks.filter((each) => each.in === 'task').map((each) => each.id))
    }
  })

  it('shows a task list as a list and as a table of the same tasks, each nested by the task it is part of and opening a task as a page, and what is coming by their schedules', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'tasks')!)
    expect(openingOn(doc, null)).toMatchObject({ kind: 'list', of: 't-tasks', nestBy: 't-part', opens: 'task' })
    expect(openingBlocks(doc).map(openingName)).toEqual(['Default', 'Table', 'Upcoming'])
    expect(openingOn(doc, 'tasks-upcoming')).toMatchObject({ kind: 'upcoming', of: 't-tasks', field: 't-when', opens: 'task' })
    expect(openingOn(doc, 'tasks-table')).toMatchObject({ kind: 'table', of: 't-tasks', nestBy: 't-part', opens: 'task' })
    expect(getBlock(doc, 'task')).toMatchObject({ kind: 'record', of: 't-tasks', in: null })
    expect(blocksIn(doc, 'task').map((block) => (block.kind === 'field' ? block.field : block.kind))).toEqual(['t-title', 't-status', 't-assignee', 't-when', 't-notes', 't-part'])
    expect(getField(doc, 't-part')).toMatchObject({ name: 'Part of', kind: 'reference', owned: true, target: { level: 't-tasks' } })
  })

  it('gives the task list an "Assigned to" field that picks a collection member', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.label === 'Task list')!)
    expect(listFields(doc, 't-tasks').find((field) => field.name === 'Assigned to')?.kind).toBe('person')
  })

  it('keeps food orders as two tables, an order pointing at its restaurant, and nothing of the document\'s own', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
    expect(listTables(doc).map((table) => table.name)).toEqual(['Restaurants', 'Orders'])
    expect(listFields(doc)).toEqual([])
    expect(listFields(doc, 'f-restaurants').map((field) => field.name)).toEqual(['Restaurant', 'Phone or rewards number', 'Notes'])
    expect(listFields(doc, 'f-orders').map((field) => field.name)).toEqual(['Restaurant', 'Who', 'Order', 'Active'])
    expect(listFields(doc, 'f-orders')[0]).toMatchObject({ kind: 'reference', target: { level: 'f-restaurants' }, listed: true, owned: true })
    expect(referringFields(doc, 'f-restaurants').map((field) => field.id)).toEqual(['o-restaurant'])
  })

  it('names a restaurant by its name and an order by what it is, not by who it is for', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
    expect(nameField(doc, 'f-restaurants')).toMatchObject({ id: 'r-name' })
    expect(nameField(doc, 'f-orders')).toMatchObject({ id: 'o-what' })
  })

  it('opens every template on a block called Default until someone names it', () => {
    for (const template of TEMPLATES) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      expect(openingBlocks(doc).map(openingName)[0], template.key).toBe('Default')
    }
  })

  it('starts a checklist on a list of items with a box to tick each off', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'list')!)
    expect(openingOn(doc, null)).toMatchObject({ kind: 'list', of: 'l-items', tick: 'l-done', fields: ['l-item'] })
  })

  it('lays a restaurant out as its name, its active orders by person, then its number and notes', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
    expect(openingOn(doc, null)).toMatchObject({ kind: 'list', of: 'f-restaurants', fields: ['r-name'], search: true, opens: 'restaurant' })
    expect(blocksIn(doc, 'restaurant').map((block) => (block.kind === 'field' ? block.field : block.id))).toEqual(['r-name', 'active-orders-by-person', 'r-contact', 'r-notes'])
    // Someone with nothing ticked keeps their line, and their line opens their orders at that restaurant.
    expect(getBlock(doc, 'active-orders-by-person')).toMatchObject({ kind: 'list', of: 'f-orders', through: 'o-restaurant', groupBy: ['o-who'], emptyGroups: true, filters: [{ field: 'o-active', test: 'filled' }], opens: 'orders-for-person' })
    expect(getBlock(doc, 'orders-for-person')).toMatchObject({ kind: 'list', of: 'f-orders', tick: 'o-active', in: null })
  })

  it('keeps the records of every template in a table, and makes no record outside one', () => {
    for (const template of TEMPLATES) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      expect(listFields(doc), template.key).toEqual([])
      expect(listRecords(doc), template.key).toEqual([])
    }
  })

  it('combines into one pair of tables when two devices apply food orders to the same empty document', () => {
    const template = TEMPLATES.find((each) => each.key === 'restaurants')!
    const a = new Y.Doc()
    const b = new Y.Doc()
    applyTemplate(a, template)
    applyTemplate(b, template)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    for (const doc of [a, b]) {
      expect(listTables(doc).map((table) => table.id)).toEqual(['f-restaurants', 'f-orders'])
      expect(listFields(doc, 'f-orders')).toHaveLength(4)
      expect(listFields(doc, 'f-orders')[0]!.target).toEqual({ level: 'f-restaurants' })
    }
  })

  it('keeps a restaurant\'s notes as plain text', () => {
    const template = TEMPLATES.find((each) => each.key === 'restaurants')!
    expect(template.fields.find((field) => field.id === 'r-notes')?.kind).toBe('text')
  })

  it('takes who an order is for as plain text, so it can name someone with no account', () => {
    const template = TEMPLATES.find((each) => each.key === 'restaurants')!
    expect(template.fields.find((field) => field.id === 'o-who')?.kind).toBe('text')
    expect(template.fields.some((field) => field.kind === 'person')).toBe(false)
  })

  it('starts an outline on a list that nests and numbers its lines by depth, with nothing for a line to open', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'tree')!)
    const opening = openingOn(doc, null)
    expect(opening).toMatchObject({ kind: 'list', of: 'e-items', fields: ['e-item'], nestBy: 'e-under', numbering: [{ style: '1', joined: true }] })
    expect(opening).not.toHaveProperty('opens')
    expect(opening).not.toHaveProperty('tick')
  })

  it('starts a plain table showing every field its table gains', () => {
    const plain = new Y.Doc()
    applyTemplate(plain, TEMPLATES.find((each) => each.key === 'table')!)
    expect(openingOn(plain, null)).toMatchObject({ of: 'b-rows', fields: 'all' })
  })

  it('gives a document its template\'s icon unless someone picked one by hand', () => {
    const restaurants = TEMPLATES.find((template) => template.key === 'restaurants')!
    expect(iconAfter(DEFAULT_ICONS.document, restaurants)).toBe(restaurants.icon)
    expect(iconAfter(TEMPLATES[0]!.icon, restaurants)).toBe(restaurants.icon)
    expect(iconAfter('🦆', restaurants)).toBe('🦆')
  })

  it('offers five plain kinds to start from: plain text, markdown, checklist, outline and table', () => {
    expect(BASIC.map((template) => template.label)).toEqual(['Plain Text', 'Markdown', 'Checklist', 'Outline', 'Table'])
    expect(BASIC.map((template) => template.base)).toEqual(['text', 'markdown', 'list', 'tree', 'table'])
  })

  it('files every customized template under the plain kind it is a version of, food orders under checklist and the task list under outline', () => {
    const saved = (id: string, base: SavedTemplate['base']): SavedTemplate => ({ id, base, title: id, icon: '📄', structure: '{}', order: id })
    const groups = groupTemplates([saved('packing', 'list'), saved('journal', 'markdown')])
    expect(groups.map((group) => [group.label, [...group.built.map((each) => each.label), ...group.saved.map((each) => each.title)]])).toEqual([
      ['Markdown', ['journal']],
      ['Checklist', ['Food orders', 'packing']],
      ['Outline', ['Task list']],
    ])
  })

  it.each([
    ['text', true],
    ['markdown', false],
  ])('makes a %s document one text block that holds its own words and is typed into in use', (key, plain) => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((each) => each.key === key)!)
    expect(listBlocks(doc)).toHaveLength(1)
    expect(openingOn(doc, null)).toEqual({ id: 'text', in: null, order: expect.any(String), name: '', kind: 'text', editable: true, ...(plain ? { plain: true } : {}) })
    expect(listTables(doc)).toEqual([])
    expect(listRecords(doc)).toEqual([])
  })

  it('keeps one text when two devices make the same text document apart, with what each typed', () => {
    const template = TEMPLATES.find((each) => each.key === 'text')!
    const a = new Y.Doc()
    const b = new Y.Doc()
    applyTemplate(a, template)
    applyTemplate(b, template)
    blockText(a, 'text').insert(0, [new Y.XmlText('from a')])
    blockText(b, 'text').insert(0, [new Y.XmlText('from b')])
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    for (const doc of [a, b]) {
      expect(listBlocks(doc)).toHaveLength(1)
      expect(blockText(doc, 'text').length).toBe(2)
    }
  })

  it('saves a document as a template that keeps its fields, choices and blocks and none of its content', () => {
    const source = new Y.Doc()
    applyTemplate(source, TEMPLATES.find((each) => each.key === 'tasks')!)
    const extra = addField(source, { name: 'Estimate', kind: 'number', parent: 't-tasks' })
    addRecord(source, { parent: inTable('t-tasks'), values: { 't-title': 'Buy milk', 't-status': 't-status-0' } })

    const made = new Y.Doc()
    applyTemplateStructure(made, JSON.parse(JSON.stringify(readTemplateStructure(source))))
    expect(listTables(made)).toEqual(listTables(source))
    expect(listFields(made, 't-tasks')).toEqual(listFields(source, 't-tasks'))
    expect(listFields(made, 't-tasks').at(-1)!.id).toBe(extra.id)
    expect(listChoices(made, 't-status')).toEqual(listChoices(source, 't-status'))
    expect(listRecords(source, inTable('t-tasks'))).toHaveLength(1)
    expect(listRecords(made, inTable('t-tasks'))).toEqual([])
    expect(listBlocks(made)).toEqual(listBlocks(source))
  })

  it('starts a document made from a saved text template with an empty text of its own', () => {
    const source = new Y.Doc()
    applyTemplate(source, TEMPLATES.find((each) => each.key === 'markdown')!)
    blockText(source, 'text').insert(0, [new Y.XmlText('private words')])

    const made = new Y.Doc()
    applyTemplateStructure(made, readTemplateStructure(source))
    expect(openingOn(made, null)).toMatchObject({ kind: 'text', editable: true })
    expect(blockText(made, 'text').length).toBe(0)
  })

  it.todo('carries the fixed wording of a text block with a saved template')

  it('reads the plain kind of a document made before kinds were recorded from what it opens on', () => {
    const kindOf = (key: string) => {
      const doc = new Y.Doc()
      applyTemplate(doc, TEMPLATES.find((each) => each.key === key)!)
      return inferBase(doc)
    }
    expect(['text', 'markdown', 'list', 'restaurants', 'table'].map(kindOf)).toEqual(['text', 'markdown', 'list', 'list', 'table'])
    const nested = new Y.Doc()
    applyTemplate(nested, TEMPLATES.find((each) => each.key === 'tree')!)
    expect(inferBase(nested)).toBe('tree')
    // An outline is one whether or not anything is nested yet: its block says what its records nest by.
    expect(getBlock(nested, 'outline')).toMatchObject({ kind: 'list', nestBy: 'e-under' })
    // A checklist whose items nest is still a checklist.
    const boxes = new Y.Doc()
    applyTemplate(boxes, TEMPLATES.find((each) => each.key === 'tree')!)
    const ticked = addField(boxes, { name: 'Done', kind: 'checkbox', parent: 'e-items' })
    changeBlock(boxes, 'outline', { tick: ticked.id })
    expect(inferBase(boxes)).toBe('list')
    expect(getField(nested, 'e-under')).toMatchObject({ kind: 'reference', owned: true, several: false, target: { level: 'e-items' } })
  })

  it('always lists food orders alphabetically: restaurants by name, and a person\'s orders by what they are', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((each) => each.key === 'restaurants')!)
    expect(getBlock(doc, 'restaurants')).toMatchObject({ sort: [{ field: 'r-name', descending: false }] })
    expect(getBlock(doc, 'orders-for-person')).toMatchObject({ sort: [{ field: 'o-what', descending: false }] })
  })
})

describe('copying a document', () => {
  it('carries fields, records, blocks and text, and then goes its own way', () => {
    const source = new Y.Doc()
    const name = things.addField(source, { name: 'Name', kind: 'text' })
    const notes = things.addField(source, { name: 'Notes', kind: 'richtext' })
    const record = things.addRecord(source, { values: { [name.id]: 'Milk' } })
    addBlock(source, { kind: 'table', name: 'Mine', of: addTable(source, 'Things').id })
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('two litres')])
    richText(source, record.id, notes.id).insert(0, [paragraph])

    const copy = new Y.Doc()
    seedCopy(Y.encodeStateAsUpdate(source), copy)
    expect(things.listFields(copy).map((field) => field.name)).toEqual(['Name', 'Notes'])
    expect(things.listRecords(copy)[0]!.values[name.id]).toBe('Milk')
    expect(listBlocks(copy).map((block) => block.name)).toEqual(['Mine'])
    expect(fragmentText(richText(copy, record.id, notes.id))).toContain('two litres')

    setValue(copy, record.id, name.id, 'Oat milk')
    expect(things.listRecords(source)[0]!.values[name.id]).toBe('Milk')
  })
})
