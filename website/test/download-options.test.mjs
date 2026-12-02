import test from 'node:test'
import assert from 'node:assert/strict'
import {detectedDownloadFamily, groupDownloads, downloadVariant, preferredDownloadFamily} from '../public/download-options.js'
const item = (id, architecture, file = '') => ({id, architecture, file, name: id, status: 'available', channels: [{id: 'github', url: `https://example.invalid/${id}`}]})
const items = [
  item('mac', 'Apple Silicon'),
  item('mac-intel', 'Intel x64'),
  item('windows', 'x64'),
  item('windows-arm64', 'ARM64'),
  item('android', 'ARM64'),
  item('android-large', 'ARM64'),
  item('ios', 'ARM64'),
  item('ohos', 'ARM64'),
  item('linux-x64-appimage', 'x64', 'BiliMusic.AppImage'),
  item('linux-x64-deb', 'x64', 'BiliMusic.deb'),
  item('linux-arm64-appimage', 'aarch64', 'BiliMusic.AppImage'),
  item('linux-arm64-deb', 'ARM64', 'BiliMusic.deb')
]
test('architecture grouping preserves each original download identity and channel', () => {
  const groups = groupDownloads(items)
  assert.deepEqual(
    groups.map(group => group.id),
    ['mac', 'windows', 'android', 'ios', 'ohos', 'linux']
  )
  assert.deepEqual(
    groups.flatMap(group => group.items),
    items
  )
  assert.equal(groups[5].items[3], items[11])
  assert.deepEqual(items.slice(8).map(downloadVariant), ['x64 · AppImage', 'x64 · DEB', 'ARM64 · AppImage', 'ARM64 · DEB'])
  assert.deepEqual(items.slice(0, 4).map(downloadVariant), ['Apple Silicon', 'Intel', 'x64', 'ARM64'])
})
test('the initial tab follows the device without choosing an unpublished platform', () => {
  const groups = groupDownloads(items)
  for (const [agent, touch, expected] of [
    ['Android', 5, 'android'],
    ['iPhone', 5, 'ios'],
    ['Macintosh', 5, 'ios'],
    ['Macintosh', 0, 'mac'],
    ['Windows NT', 0, 'windows'],
    ['X11; Linux x86_64', 0, 'linux'],
    ['OpenHarmony Android', 5, 'ohos']
  ]) {
    assert.equal(preferredDownloadFamily(groups, agent, touch).id, expected)
  }
  assert.equal(preferredDownloadFamily(groups.slice(0, 2), 'Linux').id, 'mac')
  assert.equal(preferredDownloadFamily([], 'Linux'), undefined)
  assert.equal(detectedDownloadFamily('unrecognized browser'), undefined)
})

test('Android editions share one platform tab while preserving separate installer identities', () => {
  const group = groupDownloads(items).find(group => group.id === 'android')
  assert.deepEqual(
    group.items.map(item => item.id),
    ['android', 'android-large']
  )
  assert.deepEqual(group.items.map(downloadVariant), ['手机 / 平板', '车机 / TV · 64 位'])
  assert.notEqual(group.items[0].channels[0].url, group.items[1].channels[0].url)
})

test('32-bit large-screen APK stays in Android with a distinct architecture label', () => {
  const armv7 = item('android-large-armv7', 'ARMv7 · 32 位', 'BiliMusic_armv7.apk')
  const groups = groupDownloads([...items, armv7])
  assert.equal(groups.length, 6)
  assert.equal(groups.find(group => group.id === 'android').items.at(-1), armv7)
  assert.equal(downloadVariant(armv7), '车机 / TV · 32 位')
  assert.equal(downloadVariant(items[6]), 'iPhone / iPad')
  assert.equal(downloadVariant(items[7]), '未签名 HAP')
})

test('a universal car APK renders one variant while older separate downloads keep both', () => {
  const file = 'BiliMusic_0.5.0_build4-car_Android_LargeScreen_universal.apk'
  const channels = ['github', 'gitee'].map(id => ({id, url: `https://${id}.example.invalid/${file}`}))
  const universal = {...item('android-large', 'ARM64 / ARMv7', file), channels, version: '0.5.0', build: 4, size: 42_000_000, sha256: 'a'.repeat(64)}
  const legacy = {...universal, id: 'android-large-armv7'}
  assert.deepEqual(groupDownloads([items[4], legacy, universal])[0].items, [items[4], universal])
  assert.equal(downloadVariant(universal), '车机 / TV · ARM64 / ARMv7')
  for (const different of [{file: 'old-armv7.apk'}, {sha256: 'b'.repeat(64)}, {size: universal.size + 1}, {build: 3}, {channels: channels.slice(0, 1)}]) {
    const other = {...legacy, ...different}
    assert.deepEqual(groupDownloads([universal, other])[0].items, [universal, other])
  }
})
