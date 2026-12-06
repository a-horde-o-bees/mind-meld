import { describe, expect, it, vi } from 'vitest'
import { hearRoomMessage, onCollectionsChanged } from './notices'

describe('word that the collections changed', () => {
  it('reaches whoever is listening, on the message the server sends', () => {
    const heard = vi.fn()
    const stop = onCollectionsChanged(heard)
    hearRoomMessage('collections')
    expect(heard).toHaveBeenCalledTimes(1)

    stop()
    hearRoomMessage('collections')
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('is not set off by the other messages a room sends', () => {
    const heard = vi.fn()
    const stop = onCollectionsChanged(heard)
    hearRoomMessage('copies:2')
    expect(heard).not.toHaveBeenCalled()
    stop()
  })
})
