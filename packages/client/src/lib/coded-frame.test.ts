import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FRAME_TAGS, frameDocument, frameMain, keepAttribute, workerMain, workerSource } from './coded-frame'

describe('what a coded block’s markup keeps', () => {
  it('holds nothing that runs a script, loads from an address or sends a form', () => {
    for (const tag of ['script', 'iframe', 'frame', 'object', 'embed', 'form', 'link', 'meta', 'base', 'audio', 'video', 'source', 'track', 'canvas', 'foreignObject', 'animate', 'set', 'math', 'template', 'slot', 'portal', 'applet'])
      expect(FRAME_TAGS, tag).not.toContain(tag)
  })

  it('drops every attribute that runs a script', () => {
    expect(keepAttribute('button', 'onclick', 'x()')).toBe(false)
    expect(keepAttribute('img', 'onerror', 'x()')).toBe(false)
    expect(keepAttribute('svg', 'onload', 'x()')).toBe(false)
  })

  it('keeps an address only where a drawing points at a part of itself or a picture is carried in the markup', () => {
    // A link to a place in the block would be followed as an address of the app's own.
    expect(keepAttribute('a', 'href', '#totals')).toBe(false)
    expect(keepAttribute('a', 'xlink:href', '#totals')).toBe(false)
    expect(keepAttribute('use', 'href', '#dot')).toBe(true)
    expect(keepAttribute('use', 'xlink:href', '#dot')).toBe(true)
    expect(keepAttribute('img', 'src', 'data:image/png;base64,AAAA')).toBe(true)
    expect(keepAttribute('image', 'href', 'data:image/svg+xml,%3Csvg/%3E')).toBe(true)
    for (const address of ['https://example.com/x.png', '//example.com/x.png', 'javascript:x()', ' JavaScript:x()', 'data:text/html,<script>x()</script>', 'blob:null/1', 'x.png', '/x.png']) {
      expect(keepAttribute('a', 'href', address), address).toBe(false)
      expect(keepAttribute('img', 'src', address), address).toBe(false)
      expect(keepAttribute('image', 'href', address), address).toBe(false)
      expect(keepAttribute('use', 'href', address), address).toBe(false)
    }
    // A picture is carried, never named as a place.
    expect(keepAttribute('img', 'src', '#dot')).toBe(false)
    expect(keepAttribute('a', 'href', 'data:image/png;base64,AAAA')).toBe(false)
    expect(keepAttribute('input', 'src', 'data:image/png;base64,AAAA')).toBe(false)
  })

  it('drops what would send, load or lead elsewhere by another name', () => {
    for (const name of ['formaction', 'action', 'srcset', 'srcdoc', 'ping', 'target', 'background', 'poster', 'http-equiv', 'data']) expect(keepAttribute('div', name, 'https://example.com'), name).toBe(false)
  })

  it('keeps what only says how a thing looks or what it is', () => {
    for (const name of ['class', 'id', 'style', 'name', 'value', 'type', 'placeholder', 'data-id', 'aria-label', 'd', 'viewBox', 'fill', 'colspan', 'checked', 'disabled']) expect(keepAttribute('div', name, 'x'), name).toBe(true)
  })
})

describe('the frame a coded block runs in', () => {
  const page = frameDocument('abc123')
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page)?.[1] ?? ''

  it('lets nothing load, lets one script run and lets a worker start only from source it holds', () => {
    const rules = Object.fromEntries(policy.split('; ').map((rule) => [rule.split(' ')[0], rule.split(' ').slice(1).join(' ')]))
    expect(rules).toEqual({ 'default-src': "'none'", 'script-src': "'nonce-abc123'", 'worker-src': 'blob:', 'style-src': "'unsafe-inline'", 'img-src': 'data:', 'form-action': "'none'", 'base-uri': "'none'" })
  })

  it('sets its policy before anything else in the page', () => {
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<style>'))
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<script'))
  })

  it('carries one script, the one its policy names, and that script can be read', () => {
    const scripts = [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scripts).toHaveLength(1)
    expect(scripts[0]![1]).toBe(' nonce="abc123"')
    expect(() => new Function(scripts[0]![2]!)).not.toThrow()
  })

  it('sends into the frame only functions that stand alone', () => {
    // A function that leaned on anything imported would carry the bundler's name for it into the frame, where it is nothing.
    for (const sent of [frameMain, keepAttribute, workerMain]) expect(sent.toString()).not.toMatch(/__vi|__vite|import_/)
  })
})

describe('the page that holds coded blocks', () => {
  it('lets no frame go to an address but the sign-up check’s', () => {
    const page = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
    expect(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1]).toBe('frame-src https://challenges.cloudflare.com')
  })
})

/** A worker's side of things, run here: what the script says, and a way to tell it things. */
function worker(script: string) {
  const said: Record<string, unknown>[] = []
  const hearing = new Map<string, (event: { data?: unknown; reason?: unknown; preventDefault?: () => void }) => void>()
  const scope = { postMessage: (message: Record<string, unknown>) => said.push(message), addEventListener: (type: string, heard: (event: never) => void) => hearing.set(type, heard as never) }
  new Function('self', workerSource(script))(scope)
  const tell = async (message: unknown) => {
    hearing.get('message')!({ data: message })
    // What a script does on being told is done a moment later.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { said, tell }
}

describe('the worker a coded block’s script runs in', () => {
  const structure = { tables: { orders: { name: 'Orders', fields: {} } }, record: 'r1', readOnly: false }

  it('runs the script once it is told what the document holds, handing it that', async () => {
    const { said, tell } = worker('render(`${Object.keys(data.tables)} ${data.record} ${data.readOnly}`)')
    expect(said).toEqual([])
    await tell({ begin: structure })
    expect(said).toEqual([{ render: 'orders r1 false' }])
  })

  it('draws into one place when the script names it', async () => {
    const { said, tell } = worker("render('<b>3</b>', '#total')")
    await tell({ begin: structure })
    expect(said).toEqual([{ render: '<b>3</b>', into: '#total' }])
  })

  it('asks the app to read and to change, and hands the script the answer or the refusal', async () => {
    const { said, tell } = worker(`
      const rows = await data.read('orders')
      render(String(rows.length))
      try { await data.change({ op: 'delete_table', table: 'orders' }) } catch (refused) { render(refused.message) }
    `)
    await tell({ begin: structure })
    expect(said).toEqual([{ call: 'read', args: { table: 'orders' }, id: 1 }])
    await tell({ answer: { id: 1, result: [{ id: 'a' }, { id: 'b' }] } })
    // One change is sent as a list of one.
    expect(said.slice(1)).toEqual([{ render: '2' }, { call: 'change', args: [{ op: 'delete_table', table: 'orders' }], id: 2 }])
    await tell({ answer: { id: 2, error: 'A coded block changes records only.' } })
    expect(said.at(-1)).toEqual({ render: 'A coded block changes records only.' })
  })

  it('tells the script what people do in what it drew', async () => {
    const { said, tell } = worker("on('click', 'button[data-id]', (event) => render(event.target.data.id + event.inputs.note))")
    await tell({ begin: structure })
    expect(said).toEqual([{ listen: { id: 1, type: 'click', selector: 'button[data-id]' } }])
    await tell({ event: { listener: 1, type: 'click', target: { id: '', name: '', data: { id: 'r7' } }, inputs: { note: '!' } } })
    expect(said.at(-1)).toEqual({ render: 'r7!' })
  })

  it('tells the script when the document changed, with what it holds now', async () => {
    const { said, tell } = worker('data.watch(() => render(String(data.readOnly)))')
    await tell({ begin: structure })
    await tell({ changed: { ...structure, readOnly: true } })
    expect(said).toEqual([{ render: 'true' }])
  })

  it('says so when the script fails, at its start or later', async () => {
    const { said, tell } = worker("on('click', 'b', () => { throw new Error('later') })\nthrow new Error('at once')")
    await tell({ begin: structure })
    expect(said.at(-1)).toEqual({ failed: 'at once' })
    await tell({ event: { listener: 1 } })
    expect(said.at(-1)).toEqual({ failed: 'later' })
  })

  it('keeps the script on the second line, so the line an error names is one more than its own', () => {
    expect(workerSource('render(1)').split('\n')[1]).toBe('render(1)')
  })
})
