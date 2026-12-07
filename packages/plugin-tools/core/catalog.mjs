import {existsSync} from 'node:fs'

// When the package is packed, .packed/catalog.mjs holds the bundled catalog
// validators; in the source tree the CLI reads scripts/plugins/catalog.mjs.
const packedCatalog = new URL('../.packed/catalog.mjs', import.meta.url)
const schema = await import(existsSync(packedCatalog) ? packedCatalog : '../../../scripts/plugins/catalog.mjs')

export const {compareVersions, validateAuthor, validatePluginEntry} = schema
