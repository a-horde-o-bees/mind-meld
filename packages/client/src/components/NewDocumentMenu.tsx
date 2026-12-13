import { useMemo, useState } from 'react'
import type { LocalCollection, CustomTemplate } from '@mind-meld/core/collab/collection-channel'
import { deleteTemplate } from '../collab/deleting'
import { conflictedIn, useContentsConflicts, useContentsValue } from '../collab/contents'
import { UNSETTLED_WORDS } from '@mind-meld/core/lib/unsettled'
import { reporting } from './DocumentMenu'
import { BASIC, groupTemplates } from '@mind-meld/core/collab/templates'
import { starterOf, starterOfCustom, type Starter } from '../collab/transfer'

const NO_TEMPLATES: CustomTemplate[] = []

const UNSETTLED_TEMPLATE = 'Changed at the same time, each without seeing the other. What shows now stands until one is kept, from the collection’s conflicts in the sidebar.'

/**
 * What a new document can start as: the plain kinds, each just that one thing,
 * and under "From template" every customized version, gathered by the plain
 * kind it is a version of.
 */
export function NewDocumentItems({ contents, onPick }: { contents: LocalCollection; onPick: (starter: Starter) => void }) {
  const [expanded, setExpanded] = useState(false)
  const customTemplates = useContentsValue(contents, (read) => read.templates(), NO_TEMPLATES)
  const conflicts = useContentsConflicts(contents)
  const unsettled = useMemo(() => conflictedIn(conflicts, 'templates'), [conflicts])
  return (
    <>
      {BASIC.map((template) => (
        <button key={template.key} type="button" title={template.hint} onClick={() => onPick(starterOf(template))}>
          <span aria-hidden="true">{template.icon}</span> {template.label}
        </button>
      ))}
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        From template <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded &&
        groupTemplates(customTemplates).map((group) => (
          <div key={group.base} className="menu__group" role="group" aria-label={group.label}>
            <div className="menu__label">{group.label}</div>
            {group.built.map((template) => (
              <button key={template.key} type="button" className="menu__nested" title={template.hint} onClick={() => onPick(starterOf(template))}>
                <span aria-hidden="true">{template.icon}</span> {template.label}
              </button>
            ))}
            {group.custom.map((template) => (
              <div key={template.id} className="menu__template">
                <button type="button" className="menu__nested" onClick={() => onPick(starterOfCustom(template))}>
                  <span aria-hidden="true">{template.icon}</span> {template.title}
                  {unsettled.has(template.id) && (
                    <span className="records__unsettled" title={UNSETTLED_TEMPLATE}>
                      <span aria-hidden="true">⚠</span> {UNSETTLED_WORDS}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className="menu__remove"
                  title={`Delete the template “${template.title}”`}
                  aria-label={`Delete the template ${template.title}`}
                  onClick={() =>
                    void reporting(async () => {
                      await deleteTemplate(contents, template)
                    })
                  }
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        ))}
    </>
  )
}
