import { describe, expect, it } from 'vitest'
import { joinBackward, toggleMark } from 'prosemirror-commands'
import type { Node } from 'prosemirror-model'
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import { updateYFragment, ySyncPluginKey } from 'y-prosemirror'
import * as Y from 'yjs'
import { removesOnly } from '@mind-meld/document/collab/fullness'
import { marks, schema } from '@mind-meld/document/collab/editor-schema'
import { onlyRemoving } from './editor-full'

const FULL = 'This document is full.'
const p = (...parts: (string | Node)[]) => schema.node('paragraph', null, parts.map((part) => (typeof part === 'string' ? schema.text(part) : part)))
const bold = (text: string) => schema.text(text, [marks.strong.create()])
const page = (...paragraphs: Node[]) => schema.node('doc', null, paragraphs)

/**
 * A text editor over a document's text, written to the document the way the
 * editor's sync writes it, with whether the document is full and what the
 * person was told.
 */
function editor(start: Node, full: string | null = FULL) {
  const doc = new Y.Doc()
  const fragment = doc.getXmlFragment('text')
  const meta = { mapping: new Map(), isOMark: new Map() }
  updateYFragment(doc, fragment, start, meta)
  const told: string[] = []
  const plugins = onlyRemoving(() => full, (reason) => told.push(reason))
  let state = EditorState.create({ schema, doc: start, plugins })
  const written: Uint8Array[] = []
  doc.on('update', (update: Uint8Array) => written.push(update))
  return {
    told,
    written,
    get state() {
      return state
    },
    text: () => fragment.toString(),
    /** Make an edit as the editor would: kept only if the editor takes it, then written to the document. */
    edit(make: (state: EditorState) => Transaction | null) {
      const tr = make(state)
      if (!tr) return false
      const next = state.apply(tr)
      if (next === state) return false
      state = next
      updateYFragment(doc, fragment, state.doc, meta)
      return true
    },
    run(command: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean) {
      let made: Transaction | null = null
      command(state, (tr) => (made = tr))
      return this.edit(() => made)
    },
    /** Press a key with Ctrl held, answering whether the editor's limit handled it. */
    control(key: string) {
      const press = { key, ctrlKey: true, altKey: false, metaKey: false, shiftKey: false } as KeyboardEvent
      return plugins[0]!.props.handleKeyDown!.call(plugins[0]!, { state, dispatch: () => {} } as never, press)
    },
  }
}

describe('a text editor while its document or collection is full', () => {
  it('takes no typing, and says why once for the editor to tell', () => {
    const ed = editor(page(p('hello')))
    expect(ed.edit((state) => state.tr.insertText('!', 6))).toBe(false)
    expect(ed.text()).toBe('<paragraph>hello</paragraph>')
    expect(ed.written).toEqual([])
    expect(ed.told).toEqual([FULL])
  })

  it('takes typing while there is room', () => {
    const ed = editor(page(p('hello')), null)
    expect(ed.edit((state) => state.tr.insertText('!', 6))).toBe(true)
    expect(ed.text()).toBe('<paragraph>hello!</paragraph>')
    expect(ed.told).toEqual([])
  })

  it('takes backspacing and cutting within a paragraph, written as removals alone', () => {
    const ed = editor(page(p('hello world')))
    expect(ed.edit((state) => state.tr.delete(11, 12))).toBe(true)
    expect(ed.edit((state) => state.tr.delete(1, 7))).toBe(true)
    expect(ed.text()).toBe('<paragraph>worl</paragraph>')
    expect(ed.written.length).toBe(2)
    expect(ed.written.every(removesOnly)).toBe(true)
  })

  it('takes out text across a change of formatting as removals alone', () => {
    const ed = editor(page(p('plain ', bold('strong'), ' tail')))
    expect(ed.edit((state) => state.tr.delete(4, 10))).toBe(true)
    expect(ed.state.doc.textContent).toBe('plaong tail')
    expect(ed.written.every(removesOnly)).toBe(true)
  })

  it('takes out a whole paragraph, and an empty one backspaced into the one above, as removals alone', () => {
    const ed = editor(page(p('one'), p('two'), p(), p('four')))
    // The second paragraph, from before it to after it.
    expect(ed.edit((state) => state.tr.delete(5, 10))).toBe(true)
    // Backspace at the start of the empty paragraph, now second.
    ed.edit((state) => state.tr.setSelection(TextSelection.create(state.doc, 6)))
    expect(ed.run(joinBackward)).toBe(true)
    expect(ed.text()).toBe('<paragraph>one</paragraph><paragraph>four</paragraph>')
    expect(ed.written.length).toBe(2)
    expect(ed.written.every(removesOnly)).toBe(true)
    expect(ed.told).toEqual([])
  })

  it('refuses joining two paragraphs, which writes the words of one into the other', () => {
    const ed = editor(page(p('one'), p('two')))
    ed.edit((state) => state.tr.setSelection(TextSelection.create(state.doc, 6)))
    expect(ed.run(joinBackward)).toBe(false)
    expect(ed.edit((state) => state.tr.delete(3, 7))).toBe(false)
    expect(ed.text()).toBe('<paragraph>one</paragraph><paragraph>two</paragraph>')
    expect(ed.written).toEqual([])
    expect(ed.told).toEqual([FULL, FULL])

    const roomy = editor(page(p('one'), p('two')), null)
    roomy.edit((state) => state.tr.setSelection(TextSelection.create(state.doc, 6)))
    expect(roomy.run(joinBackward)).toBe(true)
    expect(roomy.written.some((update) => !removesOnly(update))).toBe(true)
  })

  it('refuses formatting and pasting over a selection, which write', () => {
    const ed = editor(page(p('hello')))
    ed.edit((state) => state.tr.setSelection(TextSelection.create(state.doc, 1, 6)))
    expect(ed.run(toggleMark(marks.strong))).toBe(false)
    expect(ed.edit((state) => state.tr.replaceSelectionWith(schema.text('pasted')))).toBe(false)
    expect(ed.written).toEqual([])
  })

  it('holds undo and redo, which write the document directly, and leaves them to the editor while there is room', () => {
    const ed = editor(page(p('hello')))
    expect(ed.control('z')).toBe(true)
    expect(ed.control('y')).toBe(true)
    expect(ed.told).toEqual([FULL, FULL])
    expect(editor(page(p('hello')), null).control('z')).toBe(false)
  })

  it('shows what arrives from the document, whoever wrote it', () => {
    const ed = editor(page(p('hello')))
    expect(ed.edit((state) => state.tr.insertText(' there', 6).setMeta(ySyncPluginKey, { isChangeOrigin: true }))).toBe(true)
    expect(ed.state.doc.textContent).toBe('hello there')
    expect(ed.told).toEqual([])
  })

  it.todo('empties a text when all of it is selected and deleted while full')
})
