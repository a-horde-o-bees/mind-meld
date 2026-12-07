import { useEffect, useState } from 'react'

/** Narrower than a tablet held upright: no room for the tree beside a document. */
export const PHONE_QUERY = '(width < 768px)'

/** A phone shows one of these at a time, each on the whole screen. */
export type PhonePane = 'tree' | 'file'

/** The address decides the pane, so the system back gesture returns from a document to the tree. */
export function phonePane(route: { id: string | null; page?: string }): PhonePane {
  return route.id !== null || route.page !== undefined ? 'file' : 'tree'
}

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY)
    const update = () => setPhone(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return phone
}
