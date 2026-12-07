import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {test} from 'node:test'
import {validateManifestObject} from './core/index.mjs'

const manifest = {
  id: 'test-author.demo',
  format: 'bmplugin/1',
  hostApiVersion: 2,
  version: '1.0.0',
  minAppVersion: '0.4.8',
  platforms: ['macos'],
  entry: null,
  permissions: []
}

test('validateManifestObject returns the normalized manifest', () => {
  assert.equal(validateManifestObject(structuredClone(manifest)).id, 'test-author.demo')
  assert.throws(() => validateManifestObject({...manifest, platforms: ['unknown']}), /Invalid plugin manifest/)
})

test('importing the shared core does not load esbuild', () => {
  const entry = new URL('./core/index.mjs', import.meta.url).href
  const script = `
    import {registerHooks} from 'node:module'
    let loaded = false
    registerHooks({resolve(specifier, context, next) {
      if (specifier === 'esbuild') loaded = true
      return next(specifier, context)
    }})
    await import(${JSON.stringify(entry)})
    process.stdout.write(String(loaded))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8'})
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'false')
})

test('openSubmission sends binary marketplace images unchanged and JSON as pretty text', async () => {
  const {openSubmission} = await import('./core/submission.mjs')
  const calls = []
  const cli = async (args, {stdin} = {}) => {
    calls.push({args, stdin})
    if (args[1] === 'user') return JSON.stringify({login: 'host'})
    if (args[1] === 'graphql' || args[1].endsWith('/git/refs')) return '{}'
    if (args[0] === 'pr') return 'https://github.com/host/registry/pull/1'
    throw new Error(`Unexpected ${args.join(' ')}`)
  }
  const baseline = {upstream: {full_name: 'host/registry', owner: {login: 'host'}, default_branch: 'main'}, sha: 'a'.repeat(40)}
  const icon = Buffer.from([0, 1, 2, 255])
  const shot = new Uint8Array([9, 8])
  await openSubmission(
    cli, baseline, 'host/registry',
    {'plugins/packages/a.b/plugin.json': {id: 'a.b'}, 'plugins/assets/a.b/icon.png': icon, 'plugins/assets/a.b/shot.png': shot},
    'Publish a.b', 'body', {id: 'a.b', version: '1.0.0'}
  )
  const input = JSON.parse(calls.find(call => call.args[1] === 'graphql').stdin).variables.input
  const additions = Object.fromEntries(input.fileChanges.additions.map(({path, contents}) => [path, Buffer.from(contents, 'base64')]))
  assert.deepEqual(additions['plugins/assets/a.b/icon.png'], icon)
  assert.deepEqual(additions['plugins/assets/a.b/shot.png'], Buffer.from(shot))
  assert.deepEqual(JSON.parse(additions['plugins/packages/a.b/plugin.json']), {id: 'a.b'})
  assert.match(additions['plugins/packages/a.b/plugin.json'].toString(), /\n {2}"id"/)
})
