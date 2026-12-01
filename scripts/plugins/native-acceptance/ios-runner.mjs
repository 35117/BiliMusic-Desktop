import assert from 'node:assert/strict'
import {spawn, execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {cp, mkdir, mkdtemp, readFile, readdir, symlink, writeFile} from 'node:fs/promises'
import {basename, join, extname} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {buildDesktopV4, createDesktopTrust} from '../catalog.mjs'
import {generateKeys, prepareRegistry, prepareSource, repository} from './source.mjs'
import {artworkResponses} from './artwork.mjs'
import {servePlayback} from './playback.mjs'

const device = process.argv[2]
const checkArtwork = process.env.BILIMUSIC_QA_ARTWORK === '1'
const fixtureFileInput = process.env.BILIMUSIC_QA_FILE_INPUT_FIXTURE === '1'
const checkPlayback = process.env.BILIMUSIC_QA_PLAYBACK === '1'
const checkFault = checkPlayback || process.env.BILIMUSIC_QA_FAULT === '1'
const checkClipboard = process.env.BILIMUSIC_QA_CLIPBOARD === '1'
const checkBusiness = process.env.BILIMUSIC_QA_BUSINESS === '1'
const artwork = artworkResponses()
assert.match(device ?? '', /^[a-f\d-]{36}$/i, 'Pass an iOS simulator UUID')
const simulators = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], {encoding: 'utf8'}))
const simulator = Object.values(simulators.devices)
  .flat()
  .find(item => item.udid === device)
assert.ok(simulator, 'Boot the specified iOS simulator before running the fixture')
const base = join(repository, 'artifacts/plugin-framework-optimization/acceptance-fixes')
await mkdir(base, {recursive: true})
const run = await mkdtemp(join(base, 'ios-simulator-'))
console.log('iOS simulator evidence: ' + run)
const keyDirectory = join(run, 'keys')
await mkdir(keyDirectory, {mode: 0o700})
const keys = await generateKeys(keyDirectory)
const [source, {registry, packageSha256}] = await Promise.all([prepareSource(run, {mobile: true, probe: 'ios-probe.mjs', checkArtwork, checkBusiness, checkClipboard}), prepareRegistry(run, {checkArtwork, checkFault, checkBusiness, checkFilePicker: fixtureFileInput, checkClipboard})])
const session = randomBytes(24).toString('hex')
const identifier = 'app.resonance.plugin-dev-' + session
const webRoot = join(source, 'dist')
const market = join(run, 'market')
const trust = join(run, 'trust.json')
const now = Math.floor(Date.now() / 1000)
await createDesktopTrust({
  output: trust,
  recoveryPrivateKey: keys.root.privatePath,
  publicKey: keys.old.publicPath,
  epoch: 1,
  notBefore: now - 15,
  expiresAt: now + 3600
})
await buildDesktopV4({source: registry, output: market, trust, recoveryPublicKey: keys.root.publicPath, privateKey: keys.old.privatePath, revision: 1, expiresAt: now + 3600, firstRelease: true})
const prefix = '/session-' + session + '/plugin-registry/'
const types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png'}
let boundaryHits = 0
let publishReport
const report = new Promise(resolve => {
  publishReport = resolve
})
const server = createServer(async (request, response) => {
  response.setHeader('access-control-allow-origin', '*')
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname
    if (checkPlayback && pathname === '/__qa/audio.wav') return servePlayback(request, response)
    if ((checkArtwork || checkBusiness) && pathname.startsWith('/__qa/art/')) return artwork.serve(pathname, response)
    if (pathname === '/__qa/forbidden') {
      boundaryHits++
      return response.writeHead(200).end('The plugin left its own origin')
    }
    if (pathname === '/__qa/view-open' && request.method === 'POST') {
      execFileSync('xcrun', ['simctl', 'io', device, 'screenshot', join(run, 'plugin-page.png')], {timeout: 5000})
      return response.writeHead(204).end()
    }
    const screen = /^\/__qa\/screenshot\/(daily|feed|replacement|artwork)$/.exec(pathname)
    if (screen && request.method === 'POST') {
      execFileSync('xcrun', ['simctl', 'io', device, 'screenshot', join(run, screen[1] + '-page.png')], {timeout: 5000})
      return response.writeHead(204).end()
    }
    if (pathname === '/__qa/report' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      response.writeHead(204).end()
      publishReport(JSON.parse(body))
      return
    }
    const pluginRequest = pathname.startsWith(prefix)
    const path = pluginRequest ? pathname.slice(prefix.length) : pathname.slice(1) || 'index.html'
    if (!/^[a-zA-Z0-9_./-]+$/.test(path) || path.split('/').some(part => !part || part.startsWith('.'))) return response.writeHead(404).end()
    const bytes = await readFile(join(pluginRequest ? market : webRoot, path))
    response.writeHead(200, {'content-type': types[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store'}).end(bytes)
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500).end()
  }
})
await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
const origin = 'http://127.0.0.1:' + server.address().port
const env = {
  ...process.env,
  CARGO_NET_OFFLINE: 'true',
  CARGO_INCREMENTAL: '0',
  CARGO_PROFILE_DEV_DEBUG: '0',
  CARGO_TARGET_DIR: join(repository, 'src-tauri/target'),
  TAURI_BILIMUSIC_PLUGIN_DEV_SESSION: session,
  TAURI_BILIMUSIC_PLUGIN_QA_ORIGIN: origin,
  TAURI_BILIMUSIC_PLUGIN_DESKTOP_RECOVERY_PUBLIC_KEY: keys.root.raw,
  TAURI_BILIMUSIC_PLUGIN_REGISTRY_URL: origin + prefix,
  VITE_BILIMUSIC_PLUGIN_QA_REPORT: origin,
  VITE_BILIMUSIC_EXTERNAL_PLUGINS: '1',
  TAURI_ENV_PLATFORM: 'ios',
  VITE_BILIMUSIC_QA_FILE_INPUT_FIXTURE: fixtureFileInput ? '1' : '0',
  VITE_BILIMUSIC_QA_PLAYBACK: checkPlayback ? '1' : '0',
  VITE_BILIMUSIC_QA_BUSINESS: checkBusiness ? '1' : '0'
}
const xcrun = (...args) => execFileSync('xcrun', args, {encoding: 'utf8'}).trim()
const sdk = xcrun('--sdk', 'iphonesimulator', '--show-sdk-path')
env.SDKROOT = sdk
env.LIBCLANG_PATH = join(xcrun('--find', 'clang'), '../../lib')
env.BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios_sim = '--target=arm64-apple-ios15.0-simulator -isysroot ' + JSON.stringify(sdk)
const configPath = join(source, 'src-tauri/tauri.ios.conf.json')
const config = JSON.parse(await readFile(configPath, 'utf8'))
await writeFile(configPath, JSON.stringify({...config, identifier, build: {beforeDevCommand: '', devUrl: origin}}))
const appleProject = join(source, 'src-tauri/gen/apple')
const generated = join(repository, 'src-tauri/gen/apple')
await cp(generated, appleProject, {
  recursive: true,
  filter: path => !['build', 'Externals', 'xcuserdata'].includes(basename(path))
})
for (const name of ['project.yml', 'bilimusic-desktop.xcodeproj/project.pbxproj']) {
  const path = join(appleProject, name)
  const original = await readFile(path, 'utf8')
  await writeFile(path, original.replaceAll(config.identifier, identifier))
}
const pbxproj = join(appleProject, 'bilimusic-desktop.xcodeproj/project.pbxproj')
const details = await readFile(pbxproj, 'utf8')
assert.match(details, /shellScript = "[^\n]*tauri ios xcode-script[^\n]*;/)
await writeFile(pbxproj, details.replace(/shellScript = "[^\n]*tauri ios xcode-script[^\n]*;/, 'shellScript = "true";'))
const library = join(appleProject, 'Externals', 'arm64', 'Debug')
await mkdir(library, {recursive: true})
await symlink(join(env.CARGO_TARGET_DIR, 'aarch64-apple-ios-sim/debug/libbilimusic_lib.a'), join(library, 'libapp.a'))
function build(program, ...args) {
  const child = spawn(program, args, {env, cwd: source, stdio: 'inherit', detached: true})
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => (code === 0 ? resolve() : reject(Error('Process exited with ' + (code ?? signal)))))
  })
  return {child, finished}
}
let application
const deadline = new AbortController()
try {
  await build(process.execPath, join(source, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'vite-native-probe.mts').finished
  await build('cargo', 'build', '--locked', '--target', 'aarch64-apple-ios-sim', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'external-desktop-plugins', '--lib').finished
  const derived = join(run, 'derived')
  await build('xcodebuild', '-project', join(appleProject, 'bilimusic-desktop.xcodeproj'), '-scheme', 'bilimusic-desktop_iOS', '-configuration', 'Debug', '-destination', 'id=' + device, '-derivedDataPath', derived, 'CODE_SIGNING_ALLOWED=NO', 'build').finished
  const products = join(derived, 'Build/Products/debug-iphonesimulator')
  const packageName = (await readdir(products)).find(name => name.endsWith('.app'))
  assert.ok(packageName, 'Xcode did not produce the simulator application')
  xcrun('simctl', 'install', device, join(products, packageName))
  application = build('xcrun', 'simctl', 'launch', '--console', device, identifier)
  const result = await Promise.race([
    report,
    application.finished.then(() => {
      throw Error('Simulator process exited before reporting')
    }),
    delay(600000, null, {signal: deadline.signal}).then(() => {
      throw Error('Simulator run timed out')
    })
  ])
  await writeFile(join(run, 'native-report.json'), JSON.stringify({...result, boundaryHits, device, packageSha256, artworkRequests: checkArtwork || checkBusiness ? artwork.report() : undefined}, null, 2))
  assert.equal(result.error, undefined, JSON.stringify(result))
  if (checkBusiness) assert.ok(result.business.daily && result.business.feed)
  if (checkArtwork) {
    assert.equal(result.artwork.cycles, 50)
    assert.ok(artwork.report().cancelled > 0, 'Artwork request was not cancelled')
    assert.equal(result.artwork.long.retainedOnReturn, true)
    if (!checkBusiness) assert.equal(artwork.report().fastStarted, 1, 'Reopening a page fetched the same public thumbnail again')
  }
  assert.equal(boundaryHits, 0)
  console.log('Signed iOS plugin installed, opened in the host, and stopped')
} finally {
  deadline.abort()
  if (application?.child.exitCode === null && application.child.pid) process.kill(-application.child.pid, 'SIGINT')
  if (application) xcrun('simctl', 'uninstall', device, identifier)
  server.closeAllConnections()
  server.close()
}
