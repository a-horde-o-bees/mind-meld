import { changeAsking, type LocalCollection, type ReadCustomBlock, type ReadTemplate } from '@mind-meld/core/collab/collection-channel'
import type { ReadDocument } from '@mind-meld/core/collab/collection-channel'
import { customBlockName, shownTitle } from '@mind-meld/core/collab/contents'

/** Put a question to the person, answering whether they agree. */
export type Ask = (question: string) => boolean

const confirming: Ask = (question) => window.confirm(question)

/**
 * The three deletions from a collection that the channel holds until what
 * goes is accepted, each asked in the app's own words and made only if the
 * person agrees. Each answers whether it was made.
 */
export async function deleteDocument(contents: LocalCollection, listed: ReadDocument, ask: Ask = confirming): Promise<boolean> {
  return (await changeAsking(contents, [{ op: 'delete_document', document: listed.id }], () => ask(`Delete “${shownTitle(listed)}”? This cannot be undone.`))) !== null
}

export async function deleteTemplate(contents: LocalCollection, template: ReadTemplate, ask: Ask = confirming): Promise<boolean> {
  return (await changeAsking(contents, [{ op: 'delete_custom_template', custom_template: template.id }], () => ask(`Delete the template “${shownTitle(template)}”? Documents made from it stay.`))) !== null
}

/** `label` is what the person calls the collection it is saved in. */
export async function deleteCustomBlock(contents: LocalCollection, entry: ReadCustomBlock, label: string, ask: Ask = confirming): Promise<boolean> {
  return (await changeAsking(contents, [{ op: 'delete_custom_block', custom_block: entry.id }], () => ask(`Delete the custom block “${customBlockName(entry)}” from ${label}? Copies already placed stay.`))) !== null
}
