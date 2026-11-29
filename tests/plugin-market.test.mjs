import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test from 'node:test'
import {build} from 'esbuild'

const {
  outputFiles: [bundle]
} = await build({
  entryPoints: ['src/services/pluginRegistry.ts'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  packages: 'external'
})
const module = {exports: {}}
new Function('module', 'require', bundle.text)(module, createRequire(import.meta.url))
const {enabledPluginSearchIds, matchingPlugins, pluginReleases, themeAccentPair} = module.exports

const id = 'bilimusic.bili'
const release = (version, platforms = ['car'], minAppVersion = '0.4.7') => ({version, platforms, minAppVersion})
const entry = {
  id,
  name: 'B 站热搜',
  author: 'bilimusic',
  description: '点击词条立即搜索',
  category: 'hot-search',
  keywords: ['哔哩哔哩', '榜单'],
  releases: [release('1.2.0', ['macos']), release('1.1.0'), release('1.0.0')]
}
const catalog = {authors: [{id: 'bilimusic', name: 'BiliMusic'}], plugins: [entry], revoked: []}
const snapshot = {catalog, platform: 'car', appVersion: '0.4.7'}
const installed = {
  entry,
  package: {id, version: '1.0.0', contribution: {kind: 'rankedList', provider: 'bilibili'}},
  enabled: true,
  compatible: true,
  trusted: true,
  revoked: false
}

test('the market accepts compact names, exact IDs and multiple search terms', () => {
  for (const value of ['B站热搜', 'bilimusic.bili', '热搜 哔哩', ' BILIMUSIC ']) {
    assert.deepEqual(matchingPlugins(catalog, value, 'all'), [entry])
  }
  assert.deepEqual(matchingPlugins(catalog, '榜单', 'theme'), [])
  assert.deepEqual(matchingPlugins(catalog, '热搜 foo', 'all'), [])
})

test('release selection respects native platform, version and active revocations', () => {
  assert.equal(pluginReleases(snapshot, entry).installable.version, '1.1.0')
  assert.equal(pluginReleases(snapshot, entry, installed).installable.version, '1.1.0')
  assert.equal(pluginReleases({...snapshot, appVersion: '0.4.6'}, entry).installable, undefined)
  const existing = {...installed, package: {...installed.package, version: '1.1.0'}}
  assert.equal(pluginReleases(snapshot, entry, existing).installable, undefined)
  assert.equal(pluginReleases(snapshot, entry, {...existing, trusted: false}).installable.version, '1.1.0')
  const revoked = {...snapshot, catalog: {...catalog, revoked: [{id, version: '1.1.0'}]}}
  assert.equal(pluginReleases(revoked, entry, {...existing, trusted: false}).installable, undefined)
  assert.equal(pluginReleases(revoked, entry, existing).installable, undefined)
  assert.equal(pluginReleases(revoked, entry, {...existing, revoked: true}).installable.version, '1.0.0')
})

test('old extensions remain until installed, and disabled or untrusted installs take precedence', () => {
  assert.deepEqual(enabledPluginSearchIds([], []), [])
  assert.deepEqual(enabledPluginSearchIds([], ['daily', 'bili', 'unknown']), ['daily', 'bili'])
  assert.deepEqual(enabledPluginSearchIds([installed], ['daily']), ['daily', 'bili'])
  for (const state of [{revoked: true}, {trusted: false}, {enabled: false}, {compatible: false}]) {
    assert.deepEqual(enabledPluginSearchIds([{...installed, ...state}], ['daily', 'bili']), ['daily'])
  }
})

test('theme tokens only accept colors and adapt extremes to the current color scheme', () => {
  assert.equal(themeAccentPair('url(https://example.invalid)'), undefined)
  assert.equal(themeAccentPair('#000000').light, 'rgb(0, 0, 0)')
  assert.equal(themeAccentPair('#ffffff').dark, 'rgb(255, 255, 255)')
  assert.notEqual(themeAccentPair('#000000').dark, 'rgb(0, 0, 0)')
  assert.notEqual(themeAccentPair('#ffffff').light, 'rgb(255, 255, 255)')
})
