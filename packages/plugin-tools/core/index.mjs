// Shared pure-Node core: archive and manifest rules used by both the CLI and
// @bilimusic/vite-bmplugin. Never import esbuild or any build tool from here.
export {buildPluginArchive, LIMITS, readPluginArchive} from './archive.mjs'
export {validateManifestObject} from './manifest.mjs'
