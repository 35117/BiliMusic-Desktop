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
