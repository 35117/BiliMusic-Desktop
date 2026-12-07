// Shared pure-Node core: archive, manifest and submission rules used by both
// the CLI and @bilimusic/vite-bmplugin. Never import esbuild or any build tool
// from here.
export {buildPluginArchive, LIMITS, readPluginArchive} from './archive.mjs'
export {validateManifestObject} from './manifest.mjs'
export {publishArtifact} from './publish.mjs'
export {openSubmission, mergeRelease} from './submission.mjs'
