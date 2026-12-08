import type { Template } from './templates'

/**
 * A shape three levels deep, for tests of lists inside lists: places, each
 * with a list of people, each with a list of orders to tick. No shipped
 * template nests any more, and a document made when one did still has to work.
 */
export const NESTED: Template = {
  key: 'nested',
  base: 'table',
  title: 'Nested',
  icon: '🧪',
  label: 'Nested',
  hint: '',
  fields: [
    { id: 'r-name', name: 'Restaurant', kind: 'text' },
    { id: 'r-contact', name: 'Phone or rewards number', kind: 'text' },
    { id: 'r-notes', name: 'Notes', kind: 'text' },
    { id: 'r-orders', name: 'Orders', kind: 'list' },
    { id: 'o-who', name: 'Who', kind: 'text', parent: 'r-orders' },
    { id: 'o-items', name: 'Orders', kind: 'list', parent: 'r-orders' },
    { id: 'i-what', name: 'Order', kind: 'text', parent: 'o-items' },
    { id: 'i-active', name: 'Active', kind: 'checkbox', parent: 'o-items' },
  ],
  lists: { 'r-orders': { layout: 'pages' }, 'o-items': { layout: 'checklist' } },
  screens: {
    start: 'v-own',
    views: {
      'v-own': { kind: 'list', name: 'Records', of: null, row: [{ field: 'r-name' }], open: 'v-own-record' },
      'v-own-record': { kind: 'record', name: 'One of Records', of: null, show: [{ field: 'r-name' }, { field: 'r-contact' }, { field: 'r-notes' }, { field: 'r-orders' }] },
    },
  },
}

/**
 * A task list whose records belong to the document itself and to no table,
 * as every plain shape's did. No shipped shape makes such records any more.
 */
export const LOOSE_TASKS: Template = {
  key: 'loose-tasks',
  base: 'tree',
  title: 'Loose tasks',
  icon: '🧪',
  label: 'Loose tasks',
  hint: '',
  fields: [
    { id: 't-title', name: 'Task', kind: 'text' },
    { id: 't-status', name: 'Status', kind: 'choice', choices: ['To do', 'Doing', 'Blocked', 'Done'] },
    { id: 't-assignee', name: 'Assigned to', kind: 'person' },
    { id: 't-when', name: 'When', kind: 'schedule' },
    { id: 't-notes', name: 'Notes', kind: 'richtext' },
  ],
}
