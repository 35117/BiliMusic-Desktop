// Compatibility entry: the implementation lives in ./core/archive.mjs so the
// Vite adapter can share it without loading esbuild.
export {buildPluginArchive, LIMITS, readPluginArchive} from './core/archive.mjs'
