import { useEffect, useRef } from 'react'

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

/** Must match the header the Worker reads the token from. */
export const TURNSTILE_HEADER = 'x-turnstile-token'

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string
      callback: (token: string) => void
      'expired-callback': () => void
      'error-callback': () => void
    },
  ) => string
  remove: (widgetId: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let loading: Promise<TurnstileApi> | null = null

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT_URL
    script.async = true
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile missing')))
    script.onerror = () => {
      // Let the next form shown try again, for a device that was offline.
      loading = null
      script.remove()
      reject(new Error('turnstile did not load'))
    }
    document.head.append(script)
  })
  return loading
}

/**
 * Cloudflare's human check. Reports a token when the visitor passes and null
 * when it lapses or fails. A token is accepted once, so the parent remounts
 * this (by `key`) after each request that spent one.
 */
export function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (token: string | null) => void }) {
  const container = useRef<HTMLDivElement>(null)
  const report = useRef(onToken)
  report.current = onToken

  useEffect(() => {
    let widgetId: string | null = null
    let unmounted = false
    void loadTurnstile()
      .then((turnstile) => {
        if (unmounted || !container.current) return
        widgetId = turnstile.render(container.current, {
          sitekey: siteKey,
          callback: (token) => report.current(token),
          'expired-callback': () => report.current(null),
          'error-callback': () => report.current(null),
        })
      })
      .catch(() => report.current(null))
    return () => {
      unmounted = true
      if (widgetId !== null) window.turnstile?.remove(widgetId)
    }
  }, [siteKey])

  return <div ref={container} className="auth__turnstile" />
}
