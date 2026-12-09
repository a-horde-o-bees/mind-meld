/**
 * Where a coded block runs. Its script is run in a worker, which has no page
 * to reach, no way to open a connection and nothing to talk to but the frame
 * that started it. A script let into the frame's own page could open a peer
 * connection, which no policy a page can set stops in every browser; a
 * worker has none to open. The frame draws what the script hands over and tells it
 * what people do there, and never runs a line the script wrote: its policy
 * lets only the one script below run in it. The app sets the frame apart
 * with `sandbox`, so nothing in it is of the app's origin.
 *
 * `frameMain`, `keepAttribute` and `workerMain` are sent into the frame as
 * their own source text, so each stands alone: none may use anything
 * declared outside itself.
 */

/** Every element a coded block's markup can hold. Anything else is taken out with what is inside it. */
export const FRAME_TAGS = [
  // Text and structure.
  'a', 'abbr', 'article', 'aside', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 's', 'section', 'small', 'span', 'strong', 'style', 'sub',
  'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul',
  // What people act on.
  'button', 'fieldset', 'input', 'label', 'legend', 'meter', 'optgroup', 'option', 'output', 'progress', 'select', 'textarea',
  // Drawing.
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'textPath', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath',
  'mask', 'pattern', 'marker', 'symbol', 'use', 'image',
]

/** What a script can ask to hear of. */
export const FRAME_EVENTS = ['click', 'dblclick', 'input', 'change', 'keydown', 'keyup', 'pointerdown', 'pointerup', 'pointermove', 'focusin', 'focusout']

/**
 * Whether an attribute stays on an element of a coded block's markup. Nothing
 * that runs script stays, and nothing that names an address stays unless the
 * address is a place in the block itself or a picture carried in the markup.
 */
export function keepAttribute(tag: string, name: string, value: string): boolean {
  if (name.startsWith('on')) return false
  if (['target', 'ping', 'download', 'rel', 'http-equiv', 'autofocus', 'form', 'formaction', 'formtarget', 'action', 'srcset', 'srcdoc', 'poster', 'background', 'data', 'manifest'].includes(name)) return false
  if (name === 'href' || name === 'xlink:href' || name === 'src') {
    const address = value.trim()
    if (address.startsWith('#')) return name !== 'src'
    return (tag === 'img' || tag === 'image') && /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(address)
  }
  return true
}

/** What the frame is given to look like the page around it. */
export interface FrameLook {
  font: string
  color: string
  /** `light` or `dark`, for what the browser draws itself. */
  scheme: string
}

/** What the app sends a frame that has said it is ready. */
export interface FrameStart {
  /** The worker's whole source: `workerSource` of the block's script. */
  worker: string
  html: string
  look: FrameLook
  /** What the script is told of the document before it runs. */
  shape: unknown
}

/**
 * The frame's own script. It tells the page that holds it that it is ready,
 * and is answered once with what to start and a port: everything after is
 * said over that port, which goes with this document and no other, so a
 * page the frame was somehow led to would have nothing to ask through.
 */
export function frameMain(tags: string[], events: string[], keep: (tag: string, name: string, value: string) => boolean): void {
  const host = window.parent
  let port: MessagePort | null = null
  const say = (message: unknown) => port?.postMessage(message)
  let worker: Worker | null = null
  const heard = new Map<string, { id: number; selector: string }[]>()

  const cleaned = (html: string): DocumentFragment => {
    const template = document.createElement('template')
    template.innerHTML = html
    const walk = (node: ParentNode) => {
      for (const child of [...node.children]) {
        if (!tags.includes(child.localName)) {
          child.remove()
          continue
        }
        for (const attribute of [...child.attributes]) if (!keep(child.localName, attribute.name.toLowerCase(), attribute.value)) child.removeAttribute(attribute.name)
        walk(child)
      }
    }
    walk(template.content)
    return template.content
  }

  // Drawing again replaces what someone may be typing into, so the caret is put back where the same thing is drawn again.
  const draw = (html: string, into?: string) => {
    let place: Element | null = document.body
    if (into !== undefined) {
      try {
        place = document.querySelector(into)
      } catch {
        place = null
      }
    }
    if (!place) return
    const active = document.activeElement
    const name = active?.getAttribute('name')
    const again = active && active !== document.body ? (active.id ? `#${CSS.escape(active.id)}` : name ? `[name="${CSS.escape(name)}"]` : null) : null
    const caret = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] : null
    place.replaceChildren(cleaned(html))
    const back = again ? document.querySelector<HTMLElement>(again) : null
    if (!back) return
    back.focus({ preventScroll: true })
    if (caret && (back instanceof HTMLInputElement || back instanceof HTMLTextAreaElement)) {
      try {
        back.setSelectionRange(caret[0] ?? null, caret[1] ?? null)
      } catch {
        // A box with no caret, such as a checkbox, has none to put back.
      }
    }
  }

  const told = (element: Element) => ({
    id: element.id,
    name: element.getAttribute('name') ?? '',
    ...('value' in element ? { value: String((element as HTMLInputElement).value) } : {}),
    ...('checked' in element ? { checked: (element as HTMLInputElement).checked === true } : {}),
    data: { ...(element as HTMLElement).dataset },
  })

  // What every named box in the block holds, so a button can be told what was typed beside it.
  const inputs = () => {
    const held: Record<string, unknown> = {}
    for (const box of document.querySelectorAll<HTMLInputElement>('[name]')) {
      if (!('value' in box)) continue
      if (box.type === 'checkbox') held[box.name] = box.checked
      else if (box.type !== 'radio' || box.checked) held[box.name] = box.value
    }
    return held
  }

  const listen = (type: string, id: number, selector: string) => {
    if (!events.includes(type)) return
    if (!heard.has(type)) {
      heard.set(type, [])
      document.addEventListener(
        type,
        (event) => {
          const from = event.target instanceof Element ? event.target : null
          if (!from) return
          for (const each of heard.get(type)!) {
            let matched: Element | null = null
            try {
              matched = from.closest(each.selector)
            } catch {
              // A selector that cannot be read matches nothing.
            }
            if (!matched) continue
            const at = event as Partial<PointerEvent & KeyboardEvent>
            worker?.postMessage({
              event: { listener: each.id, type, target: told(matched), inputs: inputs(), key: at.key, x: at.clientX, y: at.clientY, shift: at.shiftKey === true, ctrl: at.ctrlKey === true, alt: at.altKey === true, meta: at.metaKey === true },
            })
          }
        },
        true,
      )
    }
    heard.get(type)!.push({ id, selector })
  }

  // A link leads nowhere outside the block, and following one would leave the block blank.
  document.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) event.preventDefault()
  })

  window.addEventListener('message', (event) => {
    if (event.source !== host || port) return
    const start = (event.data as { start?: FrameStart } | null)?.start
    const given = event.ports[0]
    if (!start || !given) return
    port = given
    port.onmessage = (sent) => worker?.postMessage(sent.data)
    new ResizeObserver(() => say({ height: Math.ceil(document.documentElement.getBoundingClientRect().height) })).observe(document.documentElement)
    document.documentElement.style.colorScheme = start.look.scheme
    document.body.style.font = start.look.font
    document.body.style.color = start.look.color
    draw(start.html)
    try {
      worker = new Worker(URL.createObjectURL(new Blob([start.worker], { type: 'text/javascript' })))
    } catch (failed) {
      say({ failed: `its script could not be started: ${String(failed)}` })
      return
    }
    worker.addEventListener('error', (failed) => {
      failed.preventDefault()
      // The script stands one line down in the worker's source.
      say({ failed: `${failed.message || 'its script could not be read'}${failed.lineno > 1 ? ` (line ${failed.lineno - 1})` : ''}` })
    })
    worker.addEventListener('message', (sent) => {
      const said = sent.data as { render?: unknown; into?: unknown; listen?: { id?: unknown; type?: unknown; selector?: unknown } }
      if (typeof said.render === 'string') draw(said.render, typeof said.into === 'string' ? said.into : undefined)
      else if (said.listen && typeof said.listen.id === 'number' && typeof said.listen.type === 'string' && typeof said.listen.selector === 'string') listen(said.listen.type, said.listen.id, said.listen.selector)
      else say(sent.data)
    })
    worker.postMessage({ begin: start.shape })
  })

  host.postMessage({ ready: true }, '*')
}

/**
 * The start of every coded block's worker: what its script is handed, and
 * the talk with the frame behind it. `run` is the block's script.
 */
export function workerMain(run: (data: unknown, render: unknown, on: unknown) => unknown): void {
  const scope = self as unknown as { postMessage(message: unknown): void; addEventListener(type: string, heard: (event: never) => void): void }
  let next = 1
  const waiting = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>()
  const watching: (() => unknown)[] = []
  const handlers = new Map<number, (event: unknown) => unknown>()
  const failed = (error: unknown) => scope.postMessage({ failed: error instanceof Error ? error.message : String(error) })
  const later = (act: () => unknown) => {
    Promise.resolve()
      .then(act)
      .catch(failed)
  }
  const ask = (call: string, args: unknown) =>
    new Promise((resolve, reject) => {
      const id = next++
      waiting.set(id, { resolve, reject })
      scope.postMessage({ call, args, id })
    })
  const data = {
    tables: {} as unknown,
    record: null as unknown,
    readOnly: false as unknown,
    read: (table: unknown) => ask('read', { table }),
    change: (changes: unknown) => ask('change', Array.isArray(changes) ? changes : [changes]),
    watch: (changed: () => unknown) => {
      watching.push(changed)
    },
  }
  const told = (shape: { tables?: unknown; record?: unknown; readOnly?: unknown }) => {
    data.tables = shape.tables ?? {}
    data.record = shape.record ?? null
    data.readOnly = shape.readOnly === true
  }
  const render = (html: unknown, into?: unknown) => scope.postMessage({ render: String(html), ...(into === undefined ? {} : { into: String(into) }) })
  const on = (type: unknown, selector: unknown, handler: (event: unknown) => unknown) => {
    const id = next++
    handlers.set(id, handler)
    scope.postMessage({ listen: { id, type: String(type), selector: String(selector) } })
  }
  scope.addEventListener('message', (event: { data: { begin?: object; changed?: object; answer?: { id: number; result?: unknown; error?: string }; event?: { listener: number } } }) => {
    const message = event.data
    if (message.answer) {
      const asked = waiting.get(message.answer.id)
      waiting.delete(message.answer.id)
      if (message.answer.error !== undefined) asked?.reject(new Error(message.answer.error))
      else asked?.resolve(message.answer.result)
    } else if (message.event) {
      const handler = handlers.get(message.event.listener)
      if (handler) later(() => handler(message.event))
    } else if (message.changed) {
      told(message.changed)
      for (const changed of watching) later(changed)
    } else if (message.begin) {
      told(message.begin)
      later(() => run(data, render, on))
    }
  })
  scope.addEventListener('unhandledrejection', (event: { reason: unknown; preventDefault(): void }) => {
    event.preventDefault()
    failed(event.reason)
  })
}

/** The source of the worker a block's script runs in. The script stands on the second line, so a line an error names is one more than its own. */
export function workerSource(script: string): string {
  return `async function __block(data, render, on) {\n${script}\n}\n;(${workerMain.toString()})(__block)`
}

/**
 * The frame's whole document. Its policy lets nothing load from anywhere,
 * lets no script run but the one carrying `nonce`, and lets a worker start
 * only from source the frame holds.
 */
export function frameDocument(nonce: string): string {
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'; worker-src blob:; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`
  const style = 'html,body{margin:0;padding:0;background:transparent}body{overflow-x:auto;overflow-y:hidden}*,*::before,*::after{box-sizing:border-box}'
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${style}</style></head><body><script nonce="${nonce}">(${frameMain.toString()})(${JSON.stringify(FRAME_TAGS)},${JSON.stringify(FRAME_EVENTS)},${keepAttribute.toString()})</script></body></html>`
}
