import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { listChoices, listFields } from './records'
import { TEMPLATES, applyTemplate } from './templates'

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
    expect(listFields(doc).map((field) => field.name)).toEqual(template.fields.map((field) => field.name))
    for (const field of template.fields) {
      expect(listChoices(doc, field.id).map((choice) => choice.name)).toEqual(field.choices ?? [])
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
})
