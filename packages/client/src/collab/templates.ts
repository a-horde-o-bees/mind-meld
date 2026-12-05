import type * as Y from 'yjs'
import { addChoice, addField, type FieldKind } from './records'

/**
 * Starting shapes for a document. A template only adds fields; afterwards the
 * document is reshaped like any other.
 *
 * Field and choice ids are fixed per template, so two people who pick the same
 * template for the same empty document while offline end up with one set of
 * fields, not two.
 */
interface TemplateField {
  id: string
  name: string
  kind: FieldKind
  choices?: string[]
}

export interface Template {
  key: string
  label: string
  hint: string
  fields: TemplateField[]
}

export const TEMPLATES: Template[] = [
  {
    key: 'tasks',
    label: 'Task list',
    hint: 'Tasks with a status, a schedule that can repeat, and notes.',
    fields: [
      { id: 't-title', name: 'Task', kind: 'text' },
      { id: 't-status', name: 'Status', kind: 'choice', choices: ['To do', 'Doing', 'Blocked', 'Done'] },
      { id: 't-assignee', name: 'Assigned to', kind: 'person' },
      { id: 't-when', name: 'When', kind: 'schedule' },
      { id: 't-notes', name: 'Notes', kind: 'richtext' },
    ],
  },
  {
    key: 'list',
    label: 'List',
    hint: 'Items to tick off.',
    fields: [
      { id: 'l-item', name: 'Item', kind: 'text' },
      { id: 'l-done', name: 'Done', kind: 'checkbox' },
    ],
  },
  {
    key: 'table',
    label: 'Table',
    hint: 'A name column to build on.',
    fields: [{ id: 'b-name', name: 'Name', kind: 'text' }],
  },
  {
    key: 'notes',
    label: 'Notes',
    hint: 'Titled pages of formatted text.',
    fields: [
      { id: 'n-title', name: 'Title', kind: 'text' },
      { id: 'n-body', name: 'Text', kind: 'richtext' },
    ],
  },
]

export function applyTemplate(doc: Y.Doc, template: Template): void {
  doc.transact(() => {
    for (const field of template.fields) {
      addField(doc, { id: field.id, name: field.name, kind: field.kind })
      field.choices?.forEach((name, index) => addChoice(doc, field.id, name, `${field.id}-${index}`))
    }
  })
}
