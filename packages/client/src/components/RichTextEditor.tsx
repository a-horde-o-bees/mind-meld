import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { baseKeymap, lift, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import type { MarkType, NodeType } from 'prosemirror-model'
import { EditorState, type Command, type Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { liftListItem, wrapInList } from 'prosemirror-schema-list'
import { useEffect, useRef, useState } from 'react'
import { ySyncPlugin, yUndoPlugin } from 'y-prosemirror'
import type * as Y from 'yjs'
import type { DocHandle } from '../collab/docs'
import { useRoomWatch } from '../collab/fullness'
import { useReadOnly } from '../collab/read-only'
import { refusing } from '../lib/fullness'
import { onlyRemoving } from './editor-full'
import { glowPlugin } from './editor-glow'
import { typingIn } from './RefusalNotice'
import { editorKeymap, markdownInputRules, marks, nodes, plainKeymap, schema } from '@mind-meld/document/collab/editor-schema'

interface Props {
  fragment: Y.XmlFragment
  handle: DocHandle
  placeholder?: string
  compact?: boolean
  autoFocus?: boolean
  /** Typed and pasted without formatting: no toolbar, no shortcuts that format. */
  plain?: boolean
  /** Drawn as a box that starts one line tall and grows with what is written, where the text is a document's whole body. */
  framed?: boolean
}

export function RichTextEditor({ fragment, handle, placeholder, compact, autoFocus, plain, framed }: Props) {
  const mount = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<EditorView | null>(null)
  const [version, setVersion] = useState(0)
  const readOnly = useReadOnly()
  const roomWatch = useRoomWatch()
  const watch = useRef(roomWatch)
  watch.current = roomWatch

  useEffect(() => {
    if (!mount.current) return

    const state = EditorState.create({
      schema,
      plugins: [
        // Typing writes straight to the document, not through the channel, so a full document is kept to removing here.
        ...onlyRemoving(
          () => (watch.current ? refusing(watch.current.current()) : null),
          (reason) => typingIn(watch.current).tell(reason),
        ),
        ySyncPlugin(fragment),
        yUndoPlugin(),
        glowPlugin(handle.highlights),
        ...(plain ? [plainKeymap()] : [markdownInputRules(), editorKeymap()]),
        keymap(baseKeymap),
        dropCursor(),
        gapCursor(),
      ],
    })

    // A remote update can arrive in the same tick the view is torn down —
    // React remounts effects in development, and switching documents does the
    // same in production. Dispatching into a destroyed view throws deep inside
    // ProseMirror, so every dispatch checks first.
    let destroyed = false

    const editorView = new EditorView(mount.current, {
      state,
      attributes: { class: 'prose', 'aria-label': placeholder ?? 'Editor' },
      editable: () => !readOnly,
      handlePaste(view, event) {
        const text = plain ? event.clipboardData?.getData('text/plain') : undefined
        return text ? view.pasteText(text) : false
      },
      // ProseMirror invokes this with the view as `this`. Referring to the
      // `editorView` binding instead would throw during construction, because
      // the constructor can dispatch before the const is initialised.
      dispatchTransaction(this: EditorView, transaction: Transaction) {
        if (destroyed) return
        this.updateState(this.state.apply(transaction))
        setVersion((value) => value + 1)
      },
    })
    setView(editorView)
    if (autoFocus && !readOnly) editorView.focus()

    return () => {
      destroyed = true
      editorView.destroy()
      setView(null)
    }
    // A different fragment means a different document: rebuild the view.
  }, [fragment, handle, placeholder, autoFocus, readOnly, plain])

  return (
    <div className={`editor${compact ? ' editor--compact' : ''}${plain ? ' editor--plain' : ''}${framed ? ' editor--framed' : ''}`}>
      {!readOnly && !plain && <Toolbar view={view} compact={compact} version={version} />}
      <div className="editor__surface" ref={mount} />
    </div>
  )
}

interface ToolbarProps {
  view: EditorView | null
  compact?: boolean
  version: number
}

function Toolbar({ view, compact }: ToolbarProps) {
  const run = (command: Command) => () => {
    if (!view) return
    command(view.state, view.dispatch, view)
    view.focus()
  }

  const markActive = (type: MarkType): boolean => {
    if (!view) return false
    const { from, $from, to, empty } = view.state.selection
    return empty
      ? Boolean(type.isInSet(view.state.storedMarks ?? $from.marks()))
      : view.state.doc.rangeHasMark(from, to, type)
  }

  const blockActive = (type: NodeType, attrs?: Record<string, unknown>): boolean => {
    if (!view) return false
    const { $from, to, node } = view.state.selection as { $from: any; to: number; node?: any }
    if (node) return node.hasMarkup(type, attrs)
    return to <= $from.end() && $from.parent.hasMarkup(type, attrs)
  }

  return (
    <div className="editor__toolbar" role="toolbar" aria-label="Formatting">
      <button
        type="button"
        className={markActive(marks.strong) ? 'is-active' : ''}
        onClick={run(toggleMark(marks.strong))}
        title="Bold (Ctrl+B)"
        aria-label="Bold"
      >
        <b>B</b>
      </button>
      <button
        type="button"
        className={markActive(marks.em) ? 'is-active' : ''}
        onClick={run(toggleMark(marks.em))}
        title="Italic (Ctrl+I)"
        aria-label="Italic"
      >
        <i>I</i>
      </button>
      <button
        type="button"
        className={markActive(marks.strike) ? 'is-active' : ''}
        onClick={run(toggleMark(marks.strike))}
        title="Strikethrough"
        aria-label="Strikethrough"
      >
        <s>S</s>
      </button>
      <button
        type="button"
        className={markActive(marks.code) ? 'is-active' : ''}
        onClick={run(toggleMark(marks.code))}
        title="Inline code"
        aria-label="Inline code"
      >
        {'</>'}
      </button>

      <span className="editor__divider" />

      {!compact &&
        ([1, 2, 3] as const).map((level) => (
          <button
            key={level}
            type="button"
            className={blockActive(nodes.heading, { level }) ? 'is-active' : ''}
            onClick={run(setBlockType(nodes.heading, { level }))}
            title={`Heading ${level}`}
            aria-label={`Heading ${level}`}
          >
            H{level}
          </button>
        ))}

      <button
        type="button"
        onClick={run(wrapInList(nodes.bulletList))}
        title="Bulleted list"
        aria-label="Bulleted list"
      >
        •—
      </button>
      <button
        type="button"
        onClick={run(wrapInList(nodes.orderedList))}
        title="Numbered list"
        aria-label="Numbered list"
      >
        1.
      </button>
      <button
        type="button"
        onClick={run(liftListItem(nodes.listItem))}
        title="Outdent list item (Shift+Tab)"
        aria-label="Outdent list item"
      >
        ⇤
      </button>

      {!compact && (
        <>
          <span className="editor__divider" />
          <button
            type="button"
            className={blockActive(nodes.blockquote) ? 'is-active' : ''}
            onClick={run(wrapIn(nodes.blockquote))}
            title="Quote"
            aria-label="Quote"
          >
            ❝
          </button>
          <button
            type="button"
            className={blockActive(nodes.codeBlock) ? 'is-active' : ''}
            onClick={run(setBlockType(nodes.codeBlock))}
            title="Code block"
            aria-label="Code block"
          >
            {'{ }'}
          </button>
          <button
            type="button"
            onClick={run(insertRule)}
            title="Divider"
            aria-label="Divider"
          >
            —
          </button>
          <button type="button" onClick={run(lift)} title="Unwrap" aria-label="Unwrap">
            ⇱
          </button>
          <span className="editor__divider" />
          <button type="button" onClick={run(setLink)} title="Add link" aria-label="Add link">
            🔗
          </button>
        </>
      )}
    </div>
  )
}

const insertRule: Command = (state, dispatch) => {
  if (dispatch) dispatch(state.tr.replaceSelectionWith(nodes.rule.create()))
  return true
}

const setLink: Command = (state, dispatch, view) => {
  const { from, to, empty } = state.selection
  if (empty) return false
  const href = window.prompt('Link address')
  if (href === null) return false
  const command = href === '' ? toggleMark(marks.link) : toggleMark(marks.link, { href })
  return command(state, dispatch, view)
}
