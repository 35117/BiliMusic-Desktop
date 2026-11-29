import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'

const require = createRequire(import.meta.url)
const build = process.env.BILIMUSIC_BUILD_NUMBER ?? process.env.TAURI_BILIMUSIC_BUILD_NUMBER ?? '1'
// Tauri forwards TAURI-prefixed variables to the Rust compiler launched by Xcode and Gradle.
const env = {...process.env, TAURI_BILIMUSIC_BUILD_NUMBER: build}
for (const key of ['BILIMUSIC_PLUGIN_PUBLIC_KEY', 'BILIMUSIC_PLUGIN_RECOVERY_PUBLIC_KEY']) {
  const forwarded = `TAURI_${key}`
  const value = env[key] ?? env[forwarded]
  if (value !== undefined) {
    env[forwarded] = value
    env[key] = value
  }
}
const result = spawnSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), ...process.argv.slice(2)], {env, stdio: 'inherit'})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
