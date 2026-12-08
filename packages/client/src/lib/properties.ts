/**
 * What is set on a page, said in a line each for the summary shown while its
 * properties are closed. Only what is set is said.
 */

/** Things applied one within the next: "Group by Who, then by Status". */
export function chained(lead: string, parts: string[]): string | null {
  const [first, ...rest] = parts
  return first === undefined ? null : `${lead} ${first}${rest.map((part) => `, then by ${part}`).join('')}`
}

/** Tests that must all pass: "Filter where Active is ticked and Order contains fries". */
export function allOf(lead: string, parts: string[]): string | null {
  return parts.length === 0 ? null : `${lead} ${parts.join(' and ')}`
}

export interface PageSummary {
  readOnly: boolean
  search: boolean
  /** The names of the fields gathered by, outermost first. */
  groups: string[]
  /** Whether a group with nothing left to show keeps its row. */
  emptyGroups?: boolean
  /** Each key sorted by, as it reads: "Name" or "Name, Z to A". */
  sorts: string[]
  /** Each test, as it reads: "Active is ticked". */
  filters: string[]
  /** The name of the page a row opens. */
  opens: string | null
  /** The name of the field the records nest by. */
  nestBy?: string
  numbered: boolean
  /** The heading of the column that leads to what is under each row. */
  children?: string
}

export function summarisePage(page: PageSummary): string[] {
  return [
    page.readOnly ? 'Read only' : null,
    page.search ? 'Search box' : null,
    chained('Group by', page.groups),
    page.emptyGroups && page.groups.length > 0 ? 'Empty groups shown' : null,
    chained('Sort by', page.sorts),
    allOf('Filter where', page.filters),
    page.opens === null ? null : `Row opens ${page.opens}`,
    page.nestBy ? `Nest by ${page.nestBy}` : null,
    page.children ? `Children column ${page.children}` : null,
    page.numbered ? 'Numbered' : null,
  ].filter((line): line is string => line !== null)
}
