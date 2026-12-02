import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {webcrypto} from 'node:crypto'
import {build} from 'esbuild'
import {mockIPC, clearMocks} from '@tauri-apps/api/mocks'
const [manifest, defaults, swift] = await Promise.all([readFile('native/ios-player/build.rs', 'utf8'), readFile('native/ios-player/permissions/default.toml', 'utf8'), readFile('native/ios-player/ios/Sources/PlayerPlugin.swift', 'utf8')])
const strings = text => [...text.matchAll(/"([^"]+)"/g)].map(m => m[1])
const commands = new Set(strings(manifest.match(/Builder::new\(&\[([\s\S]*?)\]/)[1]))
const permissions = new Set(strings(defaults.match(/permissions\s*=\s*\[([\s\S]*?)\]/)[1]))
const output = await build({entryPoints: ['src/features/player/iosAudio.ts'], bundle: true, write: false, format: 'cjs', platform: 'node'})
test('iOS SDK listener, queue and playback calls satisfy ACL and discard stale native revisions', async () => {
  // The simulator registers via Plugin's inherited listener path. Sending only
  // through the subclass's compatibility registry leaves real iOS listeners silent.
  assert.match(swift, /trigger\("state", data: state\)/)
  globalThis.window = {crypto: webcrypto}
  let handler, playbackPayload
  const calls = [],
    queuePayloads = []
  mockIPC((full, payload) => {
    if (full === 'account_session') return 'session-test'
    const command = full.split('|')[1]
    assert.ok(commands.has(command), `${command} missing from native command manifest`)
    assert.ok(permissions.has(`allow-${command.replaceAll('_', '-')}`), `${command} not permitted`)
    // eslint-disable-next-line security/detect-non-literal-regexp -- the command name comes from the native command manifest fixture
    assert.ok(new RegExp(`@objc public func ${command}\\(`).test(swift), `${command} has no exported Swift selector`)
    calls.push(command)
    if (command === 'queue') queuePayloads.push(payload)
    if (command === 'play') playbackPayload = payload
    if (command === 'register_listener') handler = payload.handler
    if (command === 'snapshot') return {id: 'test', status: 'playing', position: 8, revision: 3}
  })
  try {
    const m = {exports: {}}
    new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), m, m.exports)
    const audio = m.exports,
      states = []
    const subscription = await audio.observeIOSAudio(state => states.push(state))
    const emit = (index, revision, position) => window.__TAURI_INTERNALS__.runCallback(handler.id, {index, message: {id: 'test', status: 'playing', position, duration: 120, revision}})
    emit(0, 2, 5)
    emit(1, 1, 1)
    assert.equal(states.length, 1)
    assert.equal(states[0].position, 5)
    const track = {id: 'test', title: 'song'}
    await audio.prepareIOSAudio(track)
    const accountSession = await audio.syncIOSQueue([track], 'all', false)
    await audio.playIOSAudio(track, 'http://127.0.0.1:1234/token/media', 0, 0.7, true, undefined, 1, false, undefined, undefined, 0, undefined, accountSession)
    assert.equal(playbackPayload.accountSession, 'session-test')
    assert.equal(playbackPayload.accountSession, queuePayloads[0].accountSession)
    await audio.snapshotIOSAudio()
    emit(2, 2, 1)
    assert.equal(states.length, 1)
    assert.ok(audio.iosPlaybackClock() >= 8)
    await subscription.unregister()
    assert.deepEqual(calls, ['register_listener', 'control', 'queue', 'play', 'snapshot', 'remove_listener'])
    assert.ok(!commands.has('secret'), 'Keychain access must remain Rust-only')
    await audio.syncIOSQueue([track], 'off', false, null)
    assert.equal(queuePayloads.at(-1).autoResume, false)
    assert.equal(queuePayloads.at(-1).resumeThresholdSeconds, null)
    await audio.syncIOSQueue([track], 'off', false, 600, {kind: 'season', title: '合集'})
    assert.equal(queuePayloads.at(-1).autoResume, true)
    assert.equal(queuePayloads.at(-1).resumeThresholdSeconds, 600)
    assert.equal(queuePayloads.at(-1).collectionPlayback, true)
  } finally {
    clearMocks()
  }
})
