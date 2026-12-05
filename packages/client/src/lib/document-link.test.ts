import { describe, expect, it } from 'vitest'
import { documentLinkFromAddress, isDocumentLink, linkedDocument } from './document-link'

describe('document links', () => {
  it('reads the link out of a copied address', () => {
    expect(documentLinkFromAddress('https://example.com/#/col-1/doc/abc123')).toBe('doc_abc123')
    expect(documentLinkFromAddress('#/col-1/tasks/t1?task=x')).toBe('tasks_t1')
  })

  it('refuses an address that names no document', () => {
    expect(documentLinkFromAddress('https://example.com/')).toBeNull()
    expect(documentLinkFromAddress('https://example.com/#/')).toBeNull()
    expect(documentLinkFromAddress('https://example.com/#/col-1/index/abc')).toBeNull()
  })

  it('stores nothing but the document, not the collection it was in', () => {
    expect(linkedDocument('doc_abc123')).toEqual({ type: 'doc', id: 'abc123' })
    expect(isDocumentLink('index_abc')).toBe(false)
    expect(isDocumentLink('doc_a/b')).toBe(false)
  })
})
