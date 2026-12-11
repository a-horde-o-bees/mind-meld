/**
 * What a coded block's markup may hold and what its script may hear, apart
 * from the frame that enforces them so that anything can read the rules
 * without a page to run in. `keepAttribute` is sent into the frame as its
 * own source text, so it uses nothing declared outside itself.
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
 * that runs script stays, and nothing that names an address stays unless it
 * is a drawing's own reference to a part of itself or a picture carried in
 * the markup. A link keeps none: a script hears its click instead.
 */
export function keepAttribute(tag: string, name: string, value: string): boolean {
  if (name.startsWith('on')) return false
  if (['target', 'ping', 'download', 'rel', 'http-equiv', 'autofocus', 'form', 'formaction', 'formtarget', 'action', 'srcset', 'srcdoc', 'poster', 'background', 'data', 'manifest'].includes(name)) return false
  if (name === 'href' || name === 'xlink:href' || name === 'src') {
    const address = value.trim()
    if (address.startsWith('#')) return name !== 'src' && tag !== 'a'
    return (tag === 'img' || tag === 'image') && /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(address)
  }
  return true
}
