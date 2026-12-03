import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
// `BILIMUSIC_RUST_RELEASE=1` (or forwarding `--release`) builds the test
// binaries with the release profile. Local runs use it to avoid filling
// `src-tauri/target/debug`; the trade-off is a much slower rebuild.
export function rustTestArgs(args = process.argv.slice(2), env = process.env) {
  const release = args.includes('--release') || env.BILIMUSIC_RUST_RELEASE === '1'
  const profile = release && !args.includes('--release') ? ['--release'] : []
  return ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', ...profile, ...args]
}
export function rustTestEnv(base = process.env) {
  const config = JSON.parse(base.TAURI_CONFIG || '{}')
  if (process.platform === 'darwin') config.app = {...config.app, macOSPrivateApi: false}
  // Windows test executables are linked without Tauri's app manifest; see src-tauri/build.rs.
  const windows = process.platform === 'win32' ? {BILIMUSIC_WINDOWS_TEST_MANIFEST: '1'} : {}
  return {...base, ...windows, TAURI_CONFIG: JSON.stringify(config)}
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const result = spawnSync('cargo', rustTestArgs(args), {cwd: fileURLToPath(new URL('..', import.meta.url)), env: rustTestEnv(), stdio: 'inherit'})
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}
