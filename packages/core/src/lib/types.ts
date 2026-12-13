export type ListedType = 'document'

/** The plain kinds of document a new one starts as. Every template is one of these or a customized version of one. */
export const BASES = ['text', 'markdown', 'list', 'tree', 'table'] as const
export type Base = (typeof BASES)[number]

export interface ListedDocument {
  id: string
  type: ListedType
  title: string
  icon: string
  order: string
  /** The folder it is filed in, or null at the top of its collection. */
  folder: string | null
  createdAt: number
  createdBy: string
  updatedAt: number
  /** The plain kind it started as, where it was made knowing one. */
  base?: Base
}

export interface Person {
  id: string
  name: string
  email: string
  image: string | null
}
