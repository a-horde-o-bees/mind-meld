import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { getLevel, listChoices, listFields } from './records'
import { TEMPLATES, applyTemplate, iconAfter } from './templates'
import { DEFAULT_ICONS } from './collection-index'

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
    for (const field of template.fields) {
      expect(listChoices(doc, field.id).map((choice) => choice.name)).toEqual(field.choices ?? [])
      if (field.kind === 'list') expect(listFields(doc, field.id).map((each) => each.name)).toEqual(under(field.id))
    }
  })

  it('merges into one set of fields when two devices apply it to the same empty document', () => {
    const template = TEMPLATES[0]!
    const a = new Y.Doc()
    const b = new Y.Doc()
    applyTemplate(a, template)
    applyTemplate(b, template)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    for (const doc of [a, b]) {
      expect(listFields(doc).map((field) => field.name)).toEqual(template.fields.map((field) => field.name))
      expect(listChoices(doc, 't-status')).toHaveLength(4)
    }
  })

  it('gives the task list an "Assigned to" field that picks a collection member', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.label === 'Task list')!)
    expect(listFields(doc).find((field) => field.name === 'Assigned to')?.kind).toBe('person')
  })

  it('lists restaurants by name alone, each with one row per person and that person\'s orders as a checklist', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
    expect(getLevel(doc)).toEqual({ layout: 'pages', title: 'r-name', summary: [], group: null })
    expect(getLevel(doc, 'r-orders')).toEqual({ layout: 'pages', title: 'o-who', summary: ['o-items'], group: null })
    expect(getLevel(doc, 'o-items')).toMatchObject({ layout: 'checklist', title: 'i-what' })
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
    for (const template of TEMPLATES.filter((each) => each.key !== 'restaurants')) {
      const doc = new Y.Doc()
      applyTemplate(doc, template)
      expect(getLevel(doc).layout).toBe('table')
    }
  })

  it('gives a document its shape\'s icon unless someone picked one by hand', () => {
    const restaurants = TEMPLATES.find((template) => template.key === 'restaurants')!
    expect(iconAfter(DEFAULT_ICONS.doc, restaurants)).toBe(restaurants.icon)
    expect(iconAfter(TEMPLATES[0]!.icon, restaurants)).toBe(restaurants.icon)
    expect(iconAfter('🦆', restaurants)).toBe('🦆')
  })
})
