const AGENT_PREFIX = 'agent:'

/**
 * What to call each writer of a history: an account's name, by the id the
 * history holds, an agent's under its person's. Whoever can read a history
 * reads who wrote it, whether or not they share a collection with them now,
 * and an account with no name goes by its address.
 */
export async function namesOf(db: D1Database, writers: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(writers.map((writer) => (writer.startsWith(AGENT_PREFIX) ? writer.slice(AGENT_PREFIX.length) : writer)))]
  const names: Record<string, string> = {}
  for (let start = 0; start < ids.length; start += 50) {
    const slice = ids.slice(start, start + 50)
    const found = await db
      .prepare(`select "id", "name", "email" from "user" where "id" in (${slice.map(() => '?').join(', ')})`)
      .bind(...slice)
      .all<{ id: string; name: string | null; email: string }>()
    for (const row of found.results) names[row.id] = row.name?.trim() || row.email
  }
  return names
}
