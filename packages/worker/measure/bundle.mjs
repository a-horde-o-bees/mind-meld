// The measurement's bundles, made from the repo's sources with the esbuild wrangler ships with.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const fromWrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))
const esbuild = await import(pathToFileURL(fromWrangler.resolve('esbuild')).href)
const common = { bundle: true, format: 'esm', logLevel: 'warning', absWorkingDir: here }

/** The driver, for Node. */
export async function bundleCli(outfile) {
  await esbuild.build({
    ...common,
    entryPoints: [path.join(here, 'cli.ts')],
    outfile,
    platform: 'node',
    external: ['wrangler'],
    alias: { 'cloudflare:workers': path.join(here, '../test/stubs/cloudflare-workers.ts') },
    banner: { js: "import { createRequire as __measureRequire } from 'node:module'; const require = __measureRequire(import.meta.url);" },
  })
}

/** The measured room and the Worker's entry module, for workerd, as wrangler bundles the Worker. */
export async function bundleRoom(outfile) {
  await esbuild.build({
    ...common,
    entryPoints: [path.join(here, 'room-in-workerd.ts')],
    outfile,
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'import'],
    external: ['cloudflare:*', 'node:*'],
  })
}

/** A hash of every source the store builder is made from: a store is kept only while it is unchanged. */
export async function builderHash() {
  const built = await esbuild.build({ ...common, entryPoints: [path.join(here, 'stores.ts')], platform: 'node', write: false, metafile: true, outdir: path.join(here, 'out', 'dist') })
  const hash = createHash('sha256')
  for (const input of Object.keys(built.metafile.inputs).sort()) hash.update(input).update(fs.readFileSync(path.resolve(here, input)))
  return hash.digest('hex').slice(0, 16)
}

/** workerd's binary, the one wrangler runs. */
export const workerdBinary = path.join(path.dirname(fromWrangler.resolve('workerd/package.json')), 'bin', 'workerd')
