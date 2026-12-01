import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'

await build({
  entryPoints: [fileURLToPath(new URL('../../scripts/plugins/catalog.mjs', import.meta.url))],
  outfile: fileURLToPath(new URL('./.packed/catalog.mjs', import.meta.url)),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['esbuild']
})
