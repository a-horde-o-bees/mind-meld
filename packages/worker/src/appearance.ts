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

/** The set of colours other people's changes are drawn in: around the whole wheel, or one that stays apart for colour-blind eyes. */
export const PALETTES = ['standard', 'safe'] as const
export type Palette = (typeof PALETTES)[number]

export interface Appearance {
  diffMark: DiffMark
  palette: Palette
}

export const DEFAULT_APPEARANCE: Appearance = { diffMark: 'plain', palette: 'standard' }

const isMark = (value: unknown): value is DiffMark => DIFF_MARKS.includes(value as DiffMark)
const isPalette = (value: unknown): value is Palette => PALETTES.includes(value as Palette)

export async function readAppearance(db: D1Database, userId: string): Promise<Appearance> {
  const row = await db.prepare(`select "diffMark", "palette" from "appearance" where "userId" = ?`).bind(userId).first<{ diffMark: string; palette: string }>()
  // A choice this version no longer offers reads as the default.
  return {
    diffMark: row && isMark(row.diffMark) ? row.diffMark : DEFAULT_APPEARANCE.diffMark,
    palette: row && isPalette(row.palette) ? row.palette : DEFAULT_APPEARANCE.palette,
  }
}

/** Change the choices named in `input`, keeping the rest as the account has them. */
export async function setAppearance(db: D1Database, userId: string, input: { diffMark?: unknown; palette?: unknown }): Promise<Appearance> {
  if (input.diffMark === undefined && input.palette === undefined) throw new CollectionError(400, 'Name a marking or a palette to change.')
  if (input.diffMark !== undefined && !isMark(input.diffMark)) throw new CollectionError(400, `Changes are marked one of: ${DIFF_MARKS.join(', ')}.`)
  if (input.palette !== undefined && !isPalette(input.palette)) throw new CollectionError(400, `The palette is one of: ${PALETTES.join(', ')}.`)
  const now = await readAppearance(db, userId)
  const next: Appearance = { diffMark: input.diffMark ?? now.diffMark, palette: input.palette ?? now.palette }
  await db
    .prepare(
      `insert into "appearance" ("userId", "diffMark", "palette") values (?, ?, ?) on conflict ("userId") do update set "diffMark" = excluded."diffMark", "palette" = excluded."palette"`,
    )
    .bind(userId, next.diffMark, next.palette)
    .run()
  return next
}
