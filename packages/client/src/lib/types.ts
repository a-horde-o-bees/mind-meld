export type ItemType = 'doc'

export interface CollectionItem {
  id: string
  type: ItemType
  title: string
  icon: string
  order: string
  createdAt: number
  createdBy: string
  updatedAt: number
}

export interface Person {
  id: string
  name: string
  email: string
  image: string | null
}
