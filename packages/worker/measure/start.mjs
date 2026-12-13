// `npm run measure -w @mind-meld/worker`: bundles the measurement anew from the sources as they are checked out, then
// runs it.
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { builderHash, bundleCli, bundleRoom, workerdBinary } from './bundle.mjs'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out', 'dist')
await bundleCli(path.join(dist, 'cli.mjs'))
await bundleRoom(path.join(dist, 'room-in-workerd.mjs'))
process.env.MEASURE_BUILDER = await builderHash()
process.env.MEASURE_WORKERD = workerdBinary
await import(pathToFileURL(path.join(dist, 'cli.mjs')).href)
