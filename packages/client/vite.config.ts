import { execSync } from 'node:child_process'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import packageJson from '../../package.json' with { type: 'json' }
import { versionLabel } from './src/lib/version'

const WORKER_ORIGIN = process.env.WORKER_ORIGIN ?? 'http://127.0.0.1:8787'

// Workers Builds names the commit it is building; anywhere else git does, and
// a build outside a checkout shows the version alone.
function buildCommit(): string | null {
  if (process.env.WORKERS_CI_COMMIT_SHA) return process.env.WORKERS_CI_COMMIT_SHA
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
  } catch {
    return null
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(versionLabel(packageJson.version, buildCommit())),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // The app shell is precached; documents come from Yjs + IndexedDB, so
      // there is nothing useful to cache for the API or the sockets.
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: 'index.html',
        // The legal pages are files of their own; without the last entry an
        // installed app would answer their addresses with the app shell.
        navigateFallbackDenylist: [/^\/api\//, /^\/parties\//, /^\/\.well-known\//, /^\/(?:privacy|terms)(?:\.html)?$/],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\//,
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 8 } },
          },
        ],
      },
      manifest: {
        id: '/',
        name: 'Mind Meld',
        short_name: 'Planner',
        description: 'Shared documents that users shape for themselves, updating live as you type.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#12141a',
        theme_color: '#12141a',
        categories: ['productivity'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
  server: {
    // Same-origin in development too, so the session cookie is sent on the
    // websocket upgrade exactly as it is in production.
    proxy: {
      '/api': { target: WORKER_ORIGIN, changeOrigin: true },
      '/parties': { target: WORKER_ORIGIN, changeOrigin: true, ws: true },
      '/.well-known': { target: WORKER_ORIGIN, changeOrigin: true },
      '/mcp': { target: WORKER_ORIGIN, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
})
