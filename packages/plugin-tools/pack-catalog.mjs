import {copyFile, mkdir, readFile} from 'node:fs/promises'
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

const sdk = new URL('../plugin-sdk/', import.meta.url)
const packed = new URL('./.packed/plugin-sdk/', import.meta.url)
const {files} = JSON.parse(await readFile(new URL('package.json', sdk), 'utf8'))
await mkdir(packed, {recursive: true})
await Promise.all([...files, 'package.json', 'LICENSE'].map(file => copyFile(new URL(file, sdk), new URL(file, packed))))
