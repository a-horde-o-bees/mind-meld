import { useState } from 'react'
import type * as Y from 'yjs'
import { deleteTemplate, listTemplates } from '@mind-meld/document/collab/collection-index'
import { useYValue } from '../collab/hooks'
import { BASIC, groupTemplates } from '@mind-meld/document/collab/templates'
import { starterOf, starterOfSaved, type Starter } from '../collab/transfer'

/**
 * What a new document can start as: the plain kinds, each just that one thing,
 * and under "From template" every customized version, gathered by the plain
 * kind it is a version of.
 */
export function NewDocumentItems({ indexDoc, onPick }: { indexDoc: Y.Doc; onPick: (starter: Starter) => void }) {
  const [expanded, setExpanded] = useState(false)
  const saved = useYValue(indexDoc.getMap('templates'), () => listTemplates(indexDoc), [indexDoc])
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
        groupTemplates(saved).map((group) => (
          <div key={group.base} className="menu__group" role="group" aria-label={group.label}>
            <div className="menu__label">{group.label}</div>
            {group.built.map((template) => (
              <button key={template.key} type="button" className="menu__nested" title={template.hint} onClick={() => onPick(starterOf(template))}>
                <span aria-hidden="true">{template.icon}</span> {template.label}
              </button>
            ))}
            {group.saved.map((template) => (
              <div key={template.id} className="menu__template">
                <button type="button" className="menu__nested" onClick={() => onPick(starterOfSaved(template))}>
                  <span aria-hidden="true">{template.icon}</span> {template.title}
                </button>
                <button
                  type="button"
                  className="menu__remove"
                  title={`Delete the template “${template.title}”`}
                  aria-label={`Delete the template ${template.title}`}
                  onClick={() => {
                    if (window.confirm(`Delete the template “${template.title}”? Documents made from it stay.`)) deleteTemplate(indexDoc, template.id)
                  }}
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
