/**
 * What is set in a block's configuration, said in a line each for the summary
 * shown while its configuration is closed. Only what is set is said.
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

export interface ConfigurationSummary {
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

export function summariseConfiguration(configuration: ConfigurationSummary): string[] {
  return [
    configuration.readOnly ? 'Read only' : null,
    configuration.search ? 'Search box' : null,
    chained('Group by', configuration.groups),
    configuration.emptyGroups && configuration.groups.length > 0 ? 'Empty groups shown' : null,
    chained('Sort by', configuration.sorts),
    allOf('Filter where', configuration.filters),
    configuration.opens === null ? null : `Row opens ${configuration.opens}`,
    configuration.nestBy ? `Nest by ${configuration.nestBy}` : null,
    configuration.children ? `Children column ${configuration.children}` : null,
    configuration.numbered ? 'Numbered' : null,
  ].filter((line): line is string => line !== null)
}
