import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addField, addRecord, getField, inTable, listChoices, listFields, listRecords, listTables, nameField, referringFields, richText } from './records'
import { MAIN_LENS, hasOwnRecords, listLenses, readScreens } from './screens'
import { BASIC, TEMPLATES, applyShape, applyTemplate, groupTemplates, iconAfter, inferBase, readShape } from './templates'
import { DEFAULT_ICONS, type SavedTemplate } from './collection-index'

describe('templates', () => {
  it('gives every starting shape its own icon and a name for the new document', () => {
    expect(new Set(TEMPLATES.map((template) => template.icon)).size).toBe(TEMPLATES.length)
    expect(TEMPLATES.every((template) => template.title.trim() !== '')).toBe(true)
  })

  it('leaves no shape without a field, so a new document is never undefined', () => {
    expect(TEMPLATES.every((template) => template.fields.length > 0)).toBe(true)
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

  it('merges into one set of fields when two devices apply it to the same empty document', () => {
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
    }
  })

  it('nests a task list by the task each is part of, which it belongs to, and opens a task as a page', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'tasks')!)
    const { start, byId } = readScreens(doc)
    expect(byId.get(start!)).toMatchObject({ kind: 'table', of: 't-tasks', nestBy: 't-part', open: 'task' })
    expect(byId.get('task')).toMatchObject({ kind: 'record', of: 't-tasks' })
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
    // Orders mean something only under their restaurant, so they get no tab of their own.
    expect(listTables(doc).map((table) => table.shown)).toEqual([true, false])
    expect(listFields(doc)).toEqual([])
    expect(listFields(doc, 'f-restaurants').map((field) => field.name)).toEqual(['Restaurant', 'Phone or rewards number', 'Notes'])
    expect(listFields(doc, 'f-orders').map((field) => field.name)).toEqual(['Restaurant', 'Who', 'Order', 'Active'])
    expect(listFields(doc, 'f-orders')[0]).toMatchObject({ kind: 'reference', target: { level: 'f-restaurants' }, listed: true, owned: true })
    expect(referringFields(doc, 'f-restaurants').map((field) => field.id)).toEqual(['o-restaurant'])
  })

  it('names a restaurant by its name and an order by what it is, not by who it is for', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
    expect(nameField(doc, 'f-restaurants')?.id).toBe('r-name')
    expect(nameField(doc, 'f-orders')?.id).toBe('o-what')
  })

  it('gives every starting shape its pages and a Main view from the start', () => {
    for (const template of TEMPLATES) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      const screens = readScreens(doc)
      expect(screens.stored, template.key).toBe(true)
      expect(listLenses(doc), template.key).toEqual([expect.objectContaining({ id: MAIN_LENS, name: 'Main view', start: screens.start, stored: true })])
    }
  })

  it('starts a checklist on a page of items to tick off', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'list')!)
    expect(readScreens(doc).byId.get(readScreens(doc).start!)).toEqual({ kind: 'checklist', name: 'Items', of: 'l-items', tick: 'l-done', row: [{ field: 'l-item' }] })
  })

  it('keeps the records of every shape in a table, leaving only a text document its one text outside', () => {
    for (const template of TEMPLATES) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      if (template.body) continue
      expect(listTables(doc).length, template.key).toBeGreaterThan(0)
      expect(listFields(doc), template.key).toEqual([])
      expect(hasOwnRecords(doc), template.key).toBe(false)
    }
  })

  it('merges into one pair of tables when two devices apply food orders to the same empty document', () => {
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

  it('leaves every other shape as a plain table', () => {
    for (const template of TEMPLATES.filter((each) => !['restaurants', 'list', 'text', 'markdown'].includes(each.key))) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      expect(readScreens(doc).byId.get(readScreens(doc).start!)?.kind).toBe('table')
    }
  })

  it('gives a document its shape\'s icon unless someone picked one by hand', () => {
    const restaurants = TEMPLATES.find((template) => template.key === 'restaurants')!
    expect(iconAfter(DEFAULT_ICONS.doc, restaurants)).toBe(restaurants.icon)
    expect(iconAfter(TEMPLATES[0]!.icon, restaurants)).toBe(restaurants.icon)
    expect(iconAfter('🦆', restaurants)).toBe('🦆')
  })

  it('offers five plain kinds to start from: plain text, markdown, checklist, outline and table', () => {
    expect(BASIC.map((template) => template.label)).toEqual(['Plain Text', 'Markdown', 'Checklist', 'Outline', 'Table'])
    expect(BASIC.map((template) => template.base)).toEqual(['text', 'markdown', 'list', 'tree', 'table'])
  })

  it('files every customized shape under the plain kind it is a version of, food orders under checklist and the task list under outline', () => {
    const saved = (id: string, base: SavedTemplate['base']): SavedTemplate => ({ id, base, title: id, icon: '📄', shape: '{}', order: id })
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
  ])('makes a %s document one text that fills the page, not a table of texts', (key, plain) => {
    const template = TEMPLATES.find((each) => each.key === key)!
    const doc = new Y.Doc()
    applyTemplate(doc, template)
    const records = listRecords(doc)
    expect(records).toHaveLength(1)
    const { start, byId } = readScreens(doc)
    expect(byId.get(start!)).toEqual({ kind: 'text', name: 'Text', record: records[0]!.id, field: template.fields[0]!.id, ...(plain ? { plain: true } : {}) })
  })

  it('keeps one text when two devices make the same text document apart', () => {
    const template = TEMPLATES.find((each) => each.key === 'text')!
    const a = new Y.Doc()
    const b = new Y.Doc()
    applyTemplate(a, template)
    applyTemplate(b, template)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    for (const doc of [a, b]) expect(listRecords(doc)).toHaveLength(1)
  })

  it('makes a checklist items to tick off, not a table', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((each) => each.key === 'list')!)
    const { start, byId } = readScreens(doc)
    expect(byId.get(start!)).toMatchObject({ kind: 'checklist', tick: 'l-done', row: [{ field: 'l-item' }] })
  })

  it('saves a document as a shape that keeps its fields, choices and views and none of its content', () => {
    const source = new Y.Doc()
    applyTemplate(source, TEMPLATES.find((each) => each.key === 'tasks')!)
    const extra = addField(source, { name: 'Estimate', kind: 'number', parent: 't-tasks' })
    addRecord(source, { parent: inTable('t-tasks'), values: { 't-title': 'Buy milk', 't-status': 't-status-0' } })

    const made = new Y.Doc()
    applyShape(made, JSON.parse(JSON.stringify(readShape(source))))
    expect(listTables(made)).toEqual(listTables(source))
    expect(listFields(made, 't-tasks')).toEqual(listFields(source, 't-tasks'))
    expect(listFields(made, 't-tasks').at(-1)!.id).toBe(extra.id)
    expect(listChoices(made, 't-status')).toEqual(listChoices(source, 't-status'))
    expect(listRecords(source, inTable('t-tasks'))).toHaveLength(1)
    expect(listRecords(made, inTable('t-tasks'))).toEqual([])
  })

  it('starts a document made from a saved text shape with an empty text of its own', () => {
    const source = new Y.Doc()
    applyTemplate(source, TEMPLATES.find((each) => each.key === 'markdown')!)
    const written = richText(source, listRecords(source)[0]!.id, 'm-text')
    written.insert(0, [new Y.XmlText('private words')])

    const made = new Y.Doc()
    applyShape(made, readShape(source))
    expect(readScreens(made).byId.get('text')).toMatchObject({ kind: 'text', field: 'm-text' })
    expect(listRecords(made)).toHaveLength(1)
    expect(richText(made, listRecords(made)[0]!.id, 'm-text').length).toBe(0)
  })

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
    // An outline is one whether or not anything is nested yet: its page says what its records nest by.
    expect(readScreens(nested).byId.get('outline')).toMatchObject({ kind: 'table', nestBy: 'e-under' })
    expect(getField(nested, 'e-under')).toMatchObject({ kind: 'reference', owned: true, several: false, target: { level: 'e-items' } })
  })

  it('always lists food orders alphabetically: restaurants by name, and a person\'s orders by what they are', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((each) => each.key === 'restaurants')!)
    const { byId } = readScreens(doc)
    expect(byId.get('restaurants')).toMatchObject({ sort: [{ field: 'r-name', descending: false }] })
    expect(byId.get('orders-for-person')).toMatchObject({ sort: [{ field: 'o-what', descending: false }] })
  })
})
