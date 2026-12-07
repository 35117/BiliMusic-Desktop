import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {PERMISSIONS as PERMISSIONS} from '../packages/plugin-sdk/permissions.mjs'
import {METHODS, PERMISSIONS as CONTRACT_PERMISSIONS} from '../packages/plugin-sdk/contract.mjs'
import {generate, loadSource, platformAvailable, validateEntries} from '../scripts/plugins/generate-permissions.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const entryMap = entries => new Map(entries.map(entry => [entry.name, entry]))
const clone = () => structuredClone(entries)
const entries = await loadSource(root)
const byName = entryMap(entries)

test('generated permission set matches the SDK contract', async () => {
  assert.equal(PERMISSIONS.length, 34)
  assert.deepEqual([...PERMISSIONS].sort(), [...CONTRACT_PERMISSIONS].sort())
  const declaration = read('../packages/plugin-sdk/sdk.d.mts').match(/^export type PermissionName = (.+)$/m)?.[1]
  assert.ok(declaration, 'sdk.d.mts must declare PermissionName')
  const declared = [...declaration.matchAll(/'([a-z.]+)'/g)].map(match => match[1])
  assert.deepEqual([...PERMISSIONS].sort(), declared.sort())
})

test('generated platform matrix matches the hand-written Rust rules', async () => {
  const rustRules = {
    'clipboard.read': ['macos', 'windows', 'linux', 'ios'],
    'clipboard.write': ['macos', 'windows', 'linux', 'ios'],
    'files.write': ['macos', 'windows', 'linux'],
    'notifications.send': ['macos', 'windows', 'linux', 'ios', 'android', 'car']
  }
  const rustAllows = (name, platform) => PERMISSIONS.includes(name) && (rustRules[name] ? rustRules[name].includes(platform) : true)
  for (const name of PERMISSIONS) {
    for (const platform of ['macos', 'windows', 'linux', 'ios', 'android', 'car', 'harmony']) {
      assert.equal(platformAvailable(byName.get(name), platform), rustAllows(name, platform), `${name} on ${platform}`)
    }
  }
})

test('generated labels keep the 35 settings strings', async () => {
  const registry = read('../src/services/pluginRegistry.ts')
  const start = registry.indexOf('const permissionLabels: Record<string, string> = {')
  assert.ok(start >= 0, 'pluginRegistry.ts must keep the hand-written label table')
  const block = registry.slice(start, registry.indexOf('\n}', start))
  const labels = Object.fromEntries([...block.matchAll(/^ {2}'([a-z.-]+)': '([^']+)',?$/gm)].map(match => [match[1], match[2]]))
  assert.equal(Object.keys(labels).length, 35)
  assert.equal(labels['recommendation-account'], '读取已登录账号的推荐数据')

  const generated = read('../src/services/permissionLabels.generated.ts')
  const generatedBlock = generated.slice(generated.indexOf('{\n'), generated.lastIndexOf('\n}'))
  const generatedLabels = Object.fromEntries([...generatedBlock.matchAll(/^ {2}'([a-z.-]+)': '([^']+)',?$/gm)].map(match => [match[1], match[2]]))
  assert.equal(Object.keys(generatedLabels).length, 34)
  for (const [name, label] of Object.entries(generatedLabels)) assert.equal(labels[name], label, name)
  assert.equal(generatedLabels['recommendation-account'], undefined)
})

test('source validation rejects invalid fixtures', async () => {
  assert.deepEqual(validateEntries(entries, {targetVersion: '0.5.2'}), [])
  const invalid = (fixture, pattern, options = {}) => {
    const problems = validateEntries(fixture, {targetVersion: '0.5.2', ...options})
    assert.ok(
      problems.some(problem => pattern.test(problem)),
      `expected ${pattern} in:\n${problems.join('\n')}`
    )
  }

  const duplicate = clone()
  duplicate.push(structuredClone(duplicate[0]))
  invalid(duplicate, /duplicate name views\.open/)

  const uppercase = clone()
  uppercase[0].name = 'views.Open'
  invalid(uppercase, /lowercase letters and dots/)

  const long = clone()
  long[0].name = `audio.${'x'.repeat(60)}`
  invalid(long, /exceeds 64 bytes/)

  invalid(clone(), /ghost\.permission/, {methods: {...METHODS, 'ghost.call': {permission: 'ghost.permission'}}})

  const orphan = clone()
  entryMap(orphan).get('workspace.external').standalone = false
  invalid(orphan, /not referenced by METHODS/)

  const semver = clone()
  semver[0].introducedIn = '0.5'
  invalid(semver, /introducedIn must be semver/)

  const newer = clone()
  newer[0].introducedIn = '0.6.0'
  invalid(newer, /newer than target version/)

  const platform = clone()
  platform[0].platforms.include[0] = 'amiga'
  invalid(platform, /unknown platforms amiga/)

  const empty = clone()
  empty[0].platforms = {exclude: ['macos', 'windows', 'linux', 'ios', 'android', 'car', 'harmony']}
  invalid(empty, /no platform can use views\.open/)

  const risk = clone()
  risk[0].risk = 'critical'
  invalid(risk, /risk must be one of/)
})

test('committed permission artifacts are up to date', async () => {
  const {entries: source, stale} = await generate({check: true, root})
  assert.equal(source.length, 34)
  assert.deepEqual(stale, [])
})
