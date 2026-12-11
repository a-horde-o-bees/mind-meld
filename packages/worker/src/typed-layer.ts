// The typed layer sits in the client package, beside the views that grew it.
// This is the one place the Worker reaches across for it, so the rest of the
// Worker does not depend on where it lives.
export {
  applyChanges,
  NeedsAccepting,
  OperationError,
  versionsNamed,
  whatIf,
  readOutline,
  readPaged,
  readSchema,
  type PageQuery,
  type Past,
} from '@mind-meld/client/src/collab/operations'
export { adoptItem, DEFAULT_ICONS, getItem, listFolders, listItems, touchItem, updateItem } from '@mind-meld/client/src/collab/collection-index'
export { flagConflict } from '@mind-meld/client/src/collab/records'
export { flagCollision } from '@mind-meld/client/src/collab/collisions'
export { makeId } from '@mind-meld/client/src/lib/id'
export type { Base } from '@mind-meld/client/src/lib/types'
export { TEMPLATES } from '@mind-meld/client/src/collab/templates'
export { spotsOf } from '@mind-meld/client/src/collab/spots'
export { SESSION_GAP_MS } from '@mind-meld/client/src/collab/history-walk'
export { readSeenMessage, sameSeen, type Seen } from '@mind-meld/client/src/lib/seen'
export { calledAs, deleteKept, hasCode, keepBlock, keepOver, liftBlock, listKept, originOf, readSaved, type Origin } from '@mind-meld/client/src/collab/saved-blocks'
export { getBlock } from '@mind-meld/client/src/collab/blocks'
export { SchemaError } from '@mind-meld/client/src/collab/records'
