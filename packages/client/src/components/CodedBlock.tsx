import { useEffect, useMemo, useRef, useState } from 'react'
import type { Channel } from '@mind-meld/document/collab/channel'
import { codedChannel } from '../collab/coded'
import type { CodeBlock } from '@mind-meld/document/lib/block'
import { frameDocument, workerSource, type FrameStart } from '../lib/coded-frame'
import { makeId } from '@mind-meld/document/lib/id'
import { useWriterName } from '../lib/writer-names'

// A script that asks this much this fast is stuck in a loop, and every change it makes is one everybody receives.
const MOST_CHANGES = 60
const MOST_ASKS = 600
const WITHIN_MS = 10_000

/**
 * A coded block where it stands: its markup and script run in a frame set
 * apart from the app, and this is the only thing they talk to. It answers
 * what the script asks through the block's channel, and starts the block
 * afresh whenever its code or what it is wired to changes.
 */
export function CodedBlock({ block, data, record, readOnly }: { block: CodeBlock; data: Channel; /** The record it is handed inside a record block. */ record?: string; readOnly: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  // Read as the script asks, so names learned later do not start the block again.
  const nameOf = useWriterName()
  const naming = useRef(nameOf)
  naming.current = nameOf
  const [height, setHeight] = useState(0)
  const [failed, setFailed] = useState<string | null>(null)
  const [run, setRun] = useState(0)
  const uses = JSON.stringify(block.uses ?? {})
  // Everything the frame is started with: a change to any of it starts the block again.
  const started = `${run}|${readOnly}|${record ?? ''}|${uses}|${block.html ?? ''}|${block.script ?? ''}`
  const page = useMemo(() => frameDocument(makeId()), [started])

  useEffect(() => {
    setFailed(null)
    setHeight(0)
    const coded = codedChannel(data, JSON.parse(uses) as NonNullable<CodeBlock['uses']>, { record, readOnly, ask: (question) => window.confirm(question), nameOf: (writer) => naming.current(writer) })
    const asked: { at: number; change: boolean }[] = []
    let stopped = false
    // What the script asks and is told goes over a port handed to the frame's first document alone.
    const { port1: ours, port2: theirs } = new MessageChannel()
    const to = (message: unknown) => ours.postMessage(message)
    const stop = (why: string) => {
      stopped = true
      setFailed(why)
    }
    let begun = false
    const ready = (event: MessageEvent) => {
      const element = frame.current
      const within = element?.contentWindow
      if (begun || stopped || !element || !within || event.source !== within || (event.data as { ready?: unknown } | null)?.ready !== true) return
      begun = true
      const look = getComputedStyle(element.parentElement ?? document.body)
      const start: FrameStart = { worker: workerSource(block.script ?? ''), html: block.html ?? '', look: { font: look.font, color: look.color, scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' }, structure: coded.structure() }
      // The frame has no origin to name, so the port is what keeps this talk to it.
      within.postMessage({ start }, '*', [theirs])
    }
    // Nothing the frame says is taken on trust.
    ours.onmessage = (event: MessageEvent) => {
      if (stopped) return
      const said = event.data as { height?: unknown; failed?: unknown; call?: unknown; args?: unknown; id?: unknown } | null
      if (typeof said !== 'object' || said === null) return
      if (typeof said.height === 'number' && Number.isFinite(said.height)) {
        setHeight(Math.max(0, Math.min(Math.ceil(said.height), 4000)))
      } else if (typeof said.failed === 'string') {
        stop(said.failed.slice(0, 500))
      } else if (typeof said.call === 'string' && typeof said.id === 'number') {
        const now = Date.now()
        while (asked.length > 0 && now - asked[0]!.at > WITHIN_MS) asked.shift()
        asked.push({ at: now, change: said.call === 'change' })
        if (asked.length > MOST_ASKS || asked.filter((each) => each.change).length > MOST_CHANGES) {
          stop('it asked for too much too fast, as a script stuck in a loop does')
          return
        }
        try {
          to({ answer: { id: said.id, result: coded.answer(said.call, said.args) } })
        } catch (refused) {
          to({ answer: { id: said.id, error: refused instanceof Error ? refused.message : 'it could not be done' } })
        }
      }
    }
    window.addEventListener('message', ready)
    // Several changes in one go are one thing to tell the script.
    let telling = false
    const unwatch = data.watch(() => {
      if (telling || stopped) return
      telling = true
      queueMicrotask(() => {
        telling = false
        if (!stopped) to({ changed: coded.structure() })
      })
    })
    return () => {
      stopped = true
      window.removeEventListener('message', ready)
      ours.close()
      unwatch()
    }
    // `started` stands for the block's code and what it is wired to.
  }, [data, started])

  if (!block.html && !block.script) return <p className="records__empty">This coded block has no markup or script yet.</p>
  return (
    <div className="coded">
      {failed !== null && (
        <p className="coded__failed" role="alert">
          This block stopped: {failed}.{' '}
          <button type="button" onClick={() => setRun(run + 1)}>
            Run it again
          </button>
        </p>
      )}
      {/* The key starts a new frame, since a frame's document is only written once. */}
      {failed === null && <iframe key={started} ref={frame} className="coded__frame" title={block.name || 'Coded block'} sandbox="allow-scripts" srcDoc={page} style={{ height }} />}
    </div>
  )
}
