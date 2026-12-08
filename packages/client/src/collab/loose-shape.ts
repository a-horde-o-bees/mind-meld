import type { Template } from './templates'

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
  blocks: [],
}
