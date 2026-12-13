import { changeAsking, type LocalCollection, type CustomBlockEntry, type CustomTemplate } from '@mind-meld/core/collab/collection-channel'
import type { ListedDocument } from '@mind-meld/core/lib/types'

/** Put a question to the person, answering whether they agree. */
export type Ask = (question: string) => boolean

const confirming: Ask = (question) => window.confirm(question)

/**
 * The three deletions from a collection that the channel holds until what
 * goes is accepted, each asked in the app's own words and made only if the
 * person agrees. Each answers whether it was made.
 */
export async function deleteDocument(contents: LocalCollection, listed: ListedDocument, ask: Ask = confirming): Promise<boolean> {
  return (await changeAsking(contents, [{ op: 'delete_document', document: listed.id }], () => ask(`Delete “${listed.title}”? This cannot be undone.`))) !== null
}

export async function deleteTemplate(contents: LocalCollection, template: CustomTemplate, ask: Ask = confirming): Promise<boolean> {
  return (await changeAsking(contents, [{ op: 'delete_custom_template', custom_template: template.id }], () => ask(`Delete the template “${template.title}”? Documents made from it stay.`))) !== null
}

/** `label` is what the person calls the collection it is saved in. */
export async function deleteCustomBlock(contents: LocalCollection, entry: CustomBlockEntry, label: string, ask: Ask = confirming): Promise<boolean> {
  return (await changeAsking(contents, [{ op: 'delete_custom_block', custom_block: entry.id }], () => ask(`Delete the custom block “${entry.customBlock.name || 'Untitled'}” from ${label}? Copies already placed stay.`))) !== null
}
