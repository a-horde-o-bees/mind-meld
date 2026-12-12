import { useEffect, useState } from 'react'
import type { Reading } from '@mind-meld/document/collab/reading'
import type { Field } from '@mind-meld/document/collab/records'
import { CODE_MOST, wireName, type CodeBlock, type Wire } from '@mind-meld/document/lib/block'
import { InlineText, Menu } from './ui'

const nameOf = (named: { name: string } | undefined) => named?.name || 'Untitled'

/** A table wired with every field people see in it, each under a name made from its own. */
function wiredWhole(fields: Field[]): Record<string, string> {
  const wired: Record<string, string> = {}
  for (const field of fields.filter((each) => !each.hidden)) wired[wireName(field.name, Object.keys(wired), 'field')] = field.id
  return wired
}

/**
 * The tables a coded block's script reaches and the fields of each, with
 * what the script calls every one. A script is written against those names,
 * so pointing a name at another table or field is all it takes to make the
 * same script work over it.
 */
export function CodedWiring({ shown, block, set }: { shown: Reading; block: CodeBlock; set: (patch: Record<string, unknown>) => void }) {
  const tables = shown.tables()
  const uses = block.uses ?? {}
  const put = (next: Record<string, Wire>) => set({ uses: Object.keys(next).length > 0 ? next : undefined })
  const wire = (name: string, next: Wire) => put({ ...uses, [name]: next })
  return (
    <div className="coded__wires">
      <div className="structure__label">Tables its script reaches</div>
      {Object.keys(uses).length === 0 && <p className="records__empty">None yet: its script reads and changes nothing.</p>}
      {Object.entries(uses).map(([name, wired]) => {
        const fields = shown.fields(wired.table, { includeHidden: true })
        const named = wired.fields ?? {}
        const calledOf = (id: string) => Object.keys(named).find((called) => named[called] === id)
        const others = (but: string) => Object.keys(named).filter((called) => called !== but)
        const withFields = (next: Record<string, string>): Wire => ({ table: wired.table, ...(Object.keys(next).length > 0 ? { fields: next } : {}) })
        return (
          <fieldset key={name} className="coded__wire">
            <legend>
              <InlineText
                value={name}
                ariaLabel="What the script calls this table"
                onChange={(typed) => {
                  const next = wireName(typed, Object.keys(uses).filter((each) => each !== name), 'table')
                  // The same place in the list under its new name.
                  if (next !== name) put(Object.fromEntries(Object.entries(uses).map(([each, held]) => [each === name ? next : each, held])))
                }}
              />
              <span>is</span>
              <select
                aria-label="The table it stands for"
                value={wired.table}
                onChange={(event) => {
                  // Each name goes on standing for the field people call the same thing in the table chosen.
                  const there = shown.fields(event.target.value, { includeHidden: true })
                  const kept: Record<string, string> = {}
                  for (const [called, id] of Object.entries(named)) {
                    const was = fields.find((field) => field.id === id)
                    const now = was && there.find((field) => field.name === was.name && field.kind === was.kind)
                    if (now) kept[called] = now.id
                  }
                  wire(name, { table: event.target.value, ...(Object.keys(kept).length > 0 ? { fields: kept } : Object.keys(named).length > 0 ? {} : { fields: wiredWhole(there) }) })
                }}
              >
                {!tables.some((table) => table.id === wired.table) && <option value={wired.table}>A table that is gone</option>}
                {tables.map((table) => (
                  <option key={table.id} value={table.id}>
                    {nameOf(table)}
                  </option>
                ))}
              </select>
              <button type="button" className="coded__unwire" title="Stop its script reaching this table" onClick={() => put(Object.fromEntries(Object.entries(uses).filter(([each]) => each !== name)))}>
                Remove
              </button>
            </legend>
            {fields.length === 0 && <p className="records__empty">This table has no fields.</p>}
            {fields.map((field) => {
              const called = calledOf(field.id)
              return (
                <div key={field.id} className="coded__field">
                  <label>
                    <input
                      type="checkbox"
                      checked={called !== undefined}
                      onChange={(event) => {
                        if (event.target.checked) wire(name, withFields({ ...named, [wireName(field.name, Object.keys(named), 'field')]: field.id }))
                        else wire(name, withFields(Object.fromEntries(Object.entries(named).filter(([, id]) => id !== field.id))))
                      }}
                    />
                    {nameOf(field)}
                  </label>
                  {called !== undefined && (
                    <>
                      <span>as</span>
                      <InlineText
                        value={called}
                        ariaLabel={`What the script calls ${nameOf(field)}`}
                        onChange={(typed) => {
                          const next = wireName(typed, others(called), 'field')
                          if (next !== called) wire(name, withFields(Object.fromEntries(Object.entries(named).map(([each, id]) => [each === called ? next : each, id]))))
                        }}
                      />
                    </>
                  )}
                </div>
              )
            })}
          </fieldset>
        )
      })}
      {tables.length > 0 && (
        <Menu label="+ Table" title="Let its script reach another table" align="left" className="records__add">
          {(close) => (
            <>
              {tables.map((table) => (
                <button
                  key={table.id}
                  type="button"
                  onClick={() => {
                    wire(wireName(table.name, Object.keys(uses), 'table'), { table: table.id, fields: wiredWhole(shown.fields(table.id, { includeHidden: true })) })
                    close()
                  }}
                >
                  {nameOf(table)}
                </button>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  )
}

/** One of a coded block's two texts, kept when the box is left: each keeping starts the block again for everyone looking at it. */
function Source({ label, value, placeholder, onKeep }: { label: string; value: string; placeholder: string; onKeep: (next: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    if (!typing) setDraft(value)
  }, [value, typing])
  return (
    <label className="coded__source">
      <span className="structure__label">{label}</span>
      <textarea
        value={draft}
        placeholder={placeholder}
        maxLength={CODE_MOST}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={Math.min(24, Math.max(4, draft.split('\n').length + 1))}
        onFocus={() => setTyping(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          setTyping(false)
          if (draft !== value) onKeep(draft)
        }}
      />
    </label>
  )
}

/** A coded block's markup and script, and what a script is handed. */
export function CodedSource({ block, set }: { block: CodeBlock; set: (patch: Record<string, unknown>) => void }) {
  const tables = Object.keys(block.uses ?? {})
  const table = tables[0] ?? 'tasks'
  return (
    <div className="blocks__ordered coded__sources">
      <Source label="Markup" value={block.html ?? ''} placeholder={'<ul id="rows"></ul>'} onKeep={(html) => set({ html: html === '' ? undefined : html })} />
      <Source
        label="Script"
        value={block.script ?? ''}
        placeholder={`const rows = await data.read('${table}')\nrender(rows.map((row) => \`<li>\${row.id}</li>\`).join(''), '#rows')`}
        onKeep={(script) => set({ script: script === '' ? undefined : script })}
      />
      <details className="blocks__stored">
        <summary>What a script can do</summary>
        <dl className="coded__can">
          <dt>
            <code>await data.read('{table}')</code>
          </dt>
          <dd>
            The table’s records, each as <code>{'{ id, values }'}</code> with its values under the field names above.
          </dd>
          <dt>
            <code>await data.change([{'{ op, … }'}])</code>
          </dt>
          <dd>
            Changes to records of its tables, all or none: <code>add_record</code>, <code>set_values</code>, <code>move_record</code>, <code>delete_record</code>, <code>count</code>, <code>add_link</code>, <code>remove_link</code>, <code>set_outcome</code>,{' '}
            <code>clear_outcome</code>.
          </dd>
          <dt>
            <code>data.watch(() =&gt; …)</code>
          </dt>
          <dd>Called whenever anybody changes the document.</dd>
          <dt>
            <code>data.tables</code>, <code>data.record</code>, <code>data.readOnly</code>
          </dt>
          <dd>The tables and fields by name, the record it is handed inside a record block, and whether it can change anything here.</dd>
          <dt>
            <code>render(html, '#place')</code>
          </dt>
          <dd>Draws markup into the block, or into one place in it. Markup holds no scripts and loads nothing.</dd>
          <dt>
            <code>on('click', 'button', (event) =&gt; …)</code>
          </dt>
          <dd>
            Hears what users do in the block: <code>event.target</code> carries the element’s <code>id</code>, <code>name</code>, <code>value</code>, <code>checked</code> and <code>data</code>, and <code>event.inputs</code> what every named box holds.
          </dd>
        </dl>
        <p>The script runs apart from the app. It reaches these tables and nothing else: no network, no other part of the document, nothing on this device.</p>
      </details>
    </div>
  )
}
