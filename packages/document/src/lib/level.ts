export interface LevelField {
  id: string
  kind: string
  hidden?: boolean
}

/** The field that names a record: the chosen one while it exists, otherwise the first short text. */
export function titleField<T extends LevelField>(chosen: string | null, fields: T[]): T | undefined {
  return fields.find((field) => field.id === chosen && field.kind === 'text') ?? fields.find((field) => field.kind === 'text' && !field.hidden)
}
