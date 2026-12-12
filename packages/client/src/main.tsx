import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { NoRoom } from '@mind-meld/document/collab/operations'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { Authorize } from './components/Authorize'
import './styles.css'

// Keep the installed app up to date without asking: the document itself is
// always synced from the server, so reloading loses nothing.
registerSW({ immediate: true })

// A change refused for want of room in its document or collection is said, in the channel's words, to whoever made it.
window.addEventListener('error', (event) => {
  if (event.error instanceof NoRoom) window.alert(event.error.reason)
})

const container = document.getElementById('root')
if (!container) throw new Error('missing #root')

createRoot(container).render(
  <StrictMode>
    {/* The one page outside the app's own hash routes: the server sends people to it by path. */}
    {location.pathname === '/authorize' ? <Authorize /> : <App />}
  </StrictMode>,
)
