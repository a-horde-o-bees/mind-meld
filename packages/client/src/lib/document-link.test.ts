import { describe, expect, it } from 'vitest'
import { documentLinkFromAddress, isDocumentLink, linkedDocument } from './document-link'

describe('document links', () => {
  it('reads the link out of a copied address', () => {
    expect(documentLinkFromAddress('https://example.com/#/col-1/document/abc123')).toBe('document_abc123')
    expect(documentLinkFromAddress('#/col-1/tasks/t1')).toBeNull()
  })

  it('refuses an address that names no document', () => {
    expect(documentLinkFromAddress('https://example.com/')).toBeNull()
    expect(documentLinkFromAddress('https://example.com/#/')).toBeNull()
    expect(documentLinkFromAddress('https://example.com/#/col-1/index/abc')).toBeNull()
  })

  it('stores nothing but the document, not the collection it was in', () => {
    expect(linkedDocument('document_abc123')).toEqual({ type: 'document', id: 'abc123' })
    expect(isDocumentLink('collection_abc')).toBe(false)
    expect(isDocumentLink('document_a/b')).toBe(false)
  })

  it('takes no link or address under the earlier names', () => {
    expect(isDocumentLink('doc_abc123')).toBe(false)
    expect(documentLinkFromAddress('https://example.com/#/col-1/doc/abc123')).toBeNull()
  })
})
