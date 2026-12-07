import { CollectionError } from './collections'

/**
 * How the app looks to one account. Kept on the account and not the device,
 * so someone who needs a different marking has it wherever they sign in.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so it runs against
 * a real SQLite database in tests.
 */

/**
 * How what a change put in and took out is marked: with no colour, or in one of
 * the pairs of colours other tools mark a difference in, named for the colour
 * of what was put in.
 */
export const DIFF_MARKS = ['plain', 'green', 'blue'] as const
export type DiffMark = (typeof DIFF_MARKS)[number]

export interface Appearance {
  diffMark: DiffMark
}

export const DEFAULT_APPEARANCE: Appearance = { diffMark: 'plain' }

const isMark = (value: unknown): value is DiffMark => DIFF_MARKS.includes(value as DiffMark)

export async function readAppearance(db: D1Database, userId: string): Promise<Appearance> {
  const row = await db.prepare(`select "diffMark" from "appearance" where "userId" = ?`).bind(userId).first<{ diffMark: string }>()
  // A mark this version no longer offers reads as the default.
  return row && isMark(row.diffMark) ? { diffMark: row.diffMark } : DEFAULT_APPEARANCE
}

export async function setAppearance(db: D1Database, userId: string, input: { diffMark?: unknown }): Promise<Appearance> {
  if (!isMark(input.diffMark)) throw new CollectionError(400, `Changes are marked one of: ${DIFF_MARKS.join(', ')}.`)
  await db
    .prepare(`insert into "appearance" ("userId", "diffMark") values (?, ?) on conflict ("userId") do update set "diffMark" = excluded."diffMark"`)
    .bind(userId, input.diffMark)
    .run()
  return { diffMark: input.diffMark }
}
