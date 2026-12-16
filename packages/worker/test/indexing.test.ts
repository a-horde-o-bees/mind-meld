import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

type Vars = { APP_URL?: string; MIND_MELD_EXTRA_ORIGINS?: string }
type Block = { routes?: Array<string | { pattern: string }>; vars?: Vars }

// Every host an environment answers on: its routes, APP_URL and the extra origins it trusts.
function hostsOf(block: Block): string[] {
  const routes = (block.routes ?? []).map((route) => (typeof route === 'string' ? route : route.pattern).split('/')[0]!)
  const origins = [block.vars?.APP_URL, ...(block.vars?.MIND_MELD_EXTRA_ORIGINS ?? '').split(',')]
    .map((origin) => origin?.trim())
    .filter((origin): origin is string => !!origin)
    .map((origin) => new URL(origin).host)
  return [...new Set([...routes, ...origins])]
}

// The URL pattern of each `_headers` rule that sends X-Robots-Tag: noindex.
function noindexRules(): string[] {
  const text = readFileSync(new URL('../../client/public/_headers', import.meta.url), 'utf8')
  const rules: string[] = []
  let url = ''
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    if (!/^\s/.test(line)) url = line.trim()
    else if (/^x-robots-tag:\s*noindex$/i.test(line.trim())) rules.push(url)
  }
  return rules
}

describe('search engine indexing', () => {
  it("asks search engines not to index the dev environment's addresses, and only those", async () => {
    const { rawConfig } = (await import('wrangler')).experimental_readRawConfig({
      config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
    })
    const envs = rawConfig.env as Record<string, Block>
    const dev = hostsOf(envs.dev!)
    const prod = hostsOf(envs.prod!)
    expect(dev.length).toBeGreaterThan(1)
    expect(prod.length).toBeGreaterThan(1)
    expect(noindexRules().sort()).toEqual(dev.map((host) => `https://${host}/*`).sort())
  })
})
