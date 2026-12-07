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
  levels: {
    top: { layout: 'pages', title: 'r-name', summary: [] },
    lists: {
      'r-orders': { layout: 'pages', title: 'o-who', summary: ['o-items'] },
      'o-items': { layout: 'checklist', title: 'i-what' },
    },
  },
}
