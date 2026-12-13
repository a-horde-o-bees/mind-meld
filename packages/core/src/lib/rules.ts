/**
 * What a field asks of its values beyond their kind. Nothing here is ever
 * enforced on a write: two people editing apart can always combine into a value
 * that breaks a rule, so a broken rule is something read off a value and shown
 * beside it until someone puts it right.
 */

import { UNSETTLED, isUnsettled, unsettledIn, type Settling, type Unsettled } from './unsettled'

export interface Limits {
  /** The least and most a number may be. */
  min?: number
  max?: number
  /** The fewest and most characters a text may run to. */
  minLength?: number
  maxLength?: number
  /** A regular expression the whole of a text must match. */
  pattern?: string
}

/** The kinds a value can be asked for: those a person fills in on the record. */
export const REQUIRABLE = ['text', 'number', 'date', 'choice', 'link', 'document', 'person', 'reference', 'schedule']
/** The kinds a new record can start with a value of. */
export const DEFAULTABLE = ['text', 'number', 'checkbox', 'date', 'choice', 'link']

const count = (raw: unknown) => (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : undefined)
const number = (raw: unknown) => (typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined)

function matcher(pattern: string): RegExp | null {
  try {
    return new RegExp(`^(?:${pattern})$`, 'u')
  } catch {
    return null
  }
}

/** Limits read from storage or from someone's JSON, keeping only what the kind can be held to and what can be read. */
export function parseLimits(input: unknown, kind: string): Limits | null {
  let raw = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (typeof raw !== 'object' || raw === null) return null
  const given = raw as Record<string, unknown>
  const limits: Limits = {}
  if (kind === 'number') {
    const min = number(given.min)
    const max = number(given.max)
    if (min !== undefined) limits.min = min
    if (max !== undefined) limits.max = max
  }
  if (kind === 'text') {
    const minLength = count(given.minLength)
    const maxLength = count(given.maxLength)
    if (minLength !== undefined && minLength > 0) limits.minLength = minLength
    if (maxLength !== undefined) limits.maxLength = maxLength
    if (typeof given.pattern === 'string' && given.pattern !== '' && matcher(given.pattern)) limits.pattern = given.pattern
  }
  return Object.keys(limits).length > 0 ? limits : null
}

const blank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/** What is wrong with a value by its field's rules, in words for whoever is to fix it, or null when nothing is. An unsettled value is held to no rule until it is settled. */
/** What a rule reads of a record in a field: its value, the first record a reference that holds several points at, or unsettled while the value is. */
export function ruled(record: Settling & { links?: Record<string, string[]> }, field: string): unknown | Unsettled {
  return unsettledIn(record, field) ? UNSETTLED : (record.links?.[field]?.[0] ?? record.values[field])
}

export function broken(field: { kind: string; required: boolean; limits: Limits | null }, value: unknown): string | null {
  if (isUnsettled(value)) return null
  if (blank(value)) return field.required && REQUIRABLE.includes(field.kind) ? 'Needs a value' : null
  const limits = field.limits
  if (!limits) return null
  if (typeof value === 'number') {
    if (limits.min !== undefined && value < limits.min) return `Below the least allowed, ${limits.min}`
    if (limits.max !== undefined && value > limits.max) return `Above the most allowed, ${limits.max}`
  }
  if (typeof value === 'string' && field.kind === 'text') {
    const length = [...value].length
    if (limits.minLength !== undefined && length < limits.minLength) return `Shorter than ${limits.minLength} characters`
    if (limits.maxLength !== undefined && length > limits.maxLength) return `Longer than ${limits.maxLength} characters`
    if (limits.pattern !== undefined && matcher(limits.pattern)?.test(value) === false) return 'Does not match the pattern'
  }
  return null
}

/** A field's rules in a few words, in the order they are set, for where its row sums them up. */
export function summarise(field: { unique: boolean; required: boolean; defaultValue: unknown; limits: Limits | null }): string[] {
  const words: string[] = []
  if (field.defaultValue !== null) words.push('Default')
  if (field.required) words.push('Required')
  if (field.unique) words.push('Unique')
  if (field.limits) words.push('Limits')
  return words
}
