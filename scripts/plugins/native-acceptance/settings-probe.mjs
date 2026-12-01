import {createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {TrackLyricsDialog} from '/src/features/lyrics/TrackLyricsDialog'
import {getStoredLyrics, toTrackInput} from '/src/services/desktopApi'
import {invoke} from '@tauri-apps/api/core'
import {usePluginStore} from '/src/services/pluginRegistry'
import {advanceAccountEpoch} from '/src/services/accountScope'

const id = 'native-qa.page'
const check = (value, message) => {
  if (!value) throw Error(message)
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const installed = () => usePluginStore.getState().snapshot?.installed.find(item => item.package.id === id)
const code = () => invoke('extension_dispatch', {pluginId: id, kind: 'command', payload: {id: 'read', context: {trigger: 'menu'}}})
const settings = update => invoke('plugin_settings', {plugin: id, update})
const edit = kind =>
  fetch('/__qa/phase?kind=' + kind, {method: 'POST'}).then(response => {
    if (!response.ok) throw Error(kind + ' failed')
    return response.json()
  })
async function eventually(probe, message, timeout = 5000) {
  const end = performance.now() + timeout
  let lastError
  do {
    try {
      const value = await probe()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await wait(35)
  } while (performance.now() < end)
  throw Error(message + (lastError ? ' ' + JSON.stringify(lastError) : ''))
}
async function account(uid) {
  advanceAccountEpoch()
  await invoke('fixture_account', {uid})
  window.dispatchEvent(new Event('bilimusic-account-changed'))
}
async function testLyricProvider() {
  const track = {id: 'bilibili:BV1DpJMzMEWB:1', title: '验收歌曲', artist: '独立作者', durationSeconds: 30, liked: false, source: {provider: 'bilibili', bvid: 'BV1DpJMzMEWB', cid: 1, page: 1}}
  await invoke('library_save_track', {
    track: toTrackInput(track),
    expectedAccountSession: await invoke('account_session')
  })
  const mount = document.body.appendChild(document.createElement('div'))
  const root = createRoot(mount)
  const queryClient = new QueryClient()
  root.render(createElement(QueryClientProvider, {client: queryClient}, createElement(TrackLyricsDialog, {track, onClose: () => root.unmount()})))
  try {
    const sourceMenu = await eventually(() => mount.querySelector('[aria-label="筛选歌词平台"]'), 'source menu missing')
    sourceMenu.click()
    const option = await eventually(() => [...document.querySelectorAll('[role="menuitemradio"]')].find(node => node.textContent.includes('独立歌词来源')), 'plugin was not discoverable')
    check((await invoke('fixture_runtime_instances')) === 0, 'discovery started the plugin')
    option.click()
    const search = await eventually(() => [...mount.querySelectorAll('button')].find(button => button.textContent.trim() === '搜索歌词'), 'search button missing')
    search.click()
    const candidate = await eventually(() => mount.querySelector('.candidate-list button'), 'provider search did not return')
    check(candidate.textContent.includes('独立歌词来源'), 'provider attribution missing')
    check((await invoke('fixture_runtime_instances')) === 1, 'provider did not cold-activate')
    candidate.click()
    await eventually(async () => (await getStoredLyrics(track.id))?.rawText.includes('独立歌词来源'), 'host did not save selected lyrics')
  } finally {
    mount.remove()
    queryClient.clear()
  }
}
let step = 'initialize'
async function run() {
  await eventually(() => usePluginStore.getState().snapshot?.development, 'isolated development host missing', 12000)
  await eventually(() => usePluginStore.getState().snapshot?.catalog?.plugins.some(plugin => plugin.id === id), 'development catalog missing')
  await invoke('plugin_executable_install', {id, version: '1.0.0', grants: [{name: 'extensions.provide', scope: {contracts: ['catalog.lyrics-search']}}]})
  await eventually(() => installed()?.package.version === '1.0.0', 'installed plugin not observed')
  step = 'cold lyric provider'
  await testLyricProvider()
  check((await code()).build === 0, 'initial command did not activate')
  step = 'settings CAS and accounts'
  await account(1001)
  const first = await settings()
  const outcomes = await Promise.allSettled([settings({expectedRevision: first.revision, patch: {size: 12, enabled: true}}), settings({expectedRevision: first.revision, patch: {size: 13, enabled: true}})])
  check(outcomes.filter(result => result.status === 'fulfilled').length === 1, 'concurrent write was not rejected')
  check(outcomes.find(result => result.status === 'rejected')?.reason?.code === 'conflict', 'missing CAS conflict')
  const savedOne = await settings()
  await account(1002)
  const second = await settings()
  check(second.values.size === 10 && second.values.enabled === true, 'account and device settings mixed')
  await settings({expectedRevision: second.revision, patch: {size: 20}})
  await account(1001)
  check((await settings()).values.size === savedOne.values.size, 'first account did not recover')

  step = '20 consecutive automatic reloads'
  const reloadMs = []
  for (let i = 1; i <= 20; i++) {
    const started = performance.now()
    const {buildNumber} = await edit('save')
    check(buildNumber === i, 'unexpected author build')
    await eventually(async () => installed()?.package.version === '1.0.' + i && (await code()).build === i, 'code did not reload after edit ' + i)
    reloadMs.push(Math.round(performance.now() - started))
  }

  step = 'rejected migration leaves previous instance and data'
  await edit('bad-migration')
  await eventually(() => usePluginStore.getState().developmentErrors?.[id], 'failed candidate was not reported')
  check((await code()).build === 20 && (await settings()).values.size === savedOne.values.size, 'failed candidate replaced working version or settings')
  step = 'settings migration'
  const {buildNumber} = await edit('successful-migration')
  await eventually(async () => (await code()).build === buildNumber, 'successful candidate did not activate')
  check((await settings()).values.page_size === savedOne.values.size + 2, 'account one settings did not migrate')
  await account(1002)
  check((await settings()).values.page_size === 22, 'inactive account was not correctly migrated')
  step = 'rollback preview and commit'
  const preview = await invoke('plugin_executable_rollback_preview', {id})
  check(preview.settingsKeys.includes('page_size') && preview.settingsKeys.includes('size'), 'rollback impact missing')
  await invoke('plugin_executable_rollback', {id, revision: preview.revision})
  check((await settings()).values.size === 20 && (await code()).build === 20, 'rollback did not restore the account snapshot')
  const back = await invoke('plugin_executable_rollback_preview', {id})
  await invoke('plugin_executable_rollback', {id, revision: back.revision})
  check((await settings()).values.page_size === 22, 'failed to restore the backup after rollback')
  const sorted = [...reloadMs].sort((a, b) => a - b)
  return {reloadMs, p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], isolatedAccounts: true, settingsRollback: true, lyricsProvider: true}
}
if (!new URLSearchParams(location.search).has('window')) {
  setTimeout(
    () =>
      void run()
        .catch(error => ({
          error: step + ': ' + (error?.message ?? JSON.stringify(error)),
          stack: error?.stack
        }))
        .then(result => fetch('/__qa/report', {method: 'POST', body: JSON.stringify(result)})),
    100
  )
}
