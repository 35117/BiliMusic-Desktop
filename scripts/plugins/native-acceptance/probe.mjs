import {invoke} from '@tauri-apps/api/core'
import {useEmbeddedExtensionView} from '/src/features/plugins/embeddedView'
const id = 'native-qa.page'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const check = (condition, message) => {
  if (!condition) throw Error(message)
}
async function until(predicate, message, ms = 4500) {
  const end = performance.now() + ms
  while (performance.now() < end) {
    if (await predicate()) return
    await pause(30)
  }
  throw Error(message)
}
const call = (command, args = null) => invoke('extension_dispatch', {pluginId: id, kind: 'command', payload: {id: command, args, context: {trigger: 'menu', userInitiated: true}}})
const market = () => invoke('plugin_market_refresh')
const count = () => invoke('fixture_runtime_instances')
const workers = () =>
  fetch('/__qa/workers').then(response => {
    if (!response.ok) throw Error('could not inspect worker processes')
    return response.json()
  })
const view = () => useEmbeddedExtensionView.getState().current
let policy
let step = 'startup'
const phase = kind =>
  fetch('/__qa/phase?kind=' + kind, {method: 'POST'}).then(response => {
    if (!response.ok) throw Error('fixture phase failed ' + kind)
    return response.json()
  })
const open = async () => {
  const handle = await call('open', {target: new URL('/__qa/forbidden', location.href).href})
  check(typeof handle === 'string', 'missing page handle')
  await until(() => view()?.view === handle, 'embedded page did not open')
  await until(async () => {
    policy = await call('read')
    return Boolean(policy)
  }, 'isolated page did not load')
  check(policy.bridgeIsolated && policy.stayedOnPage && ['denied', 'unavailable'].includes(policy.capture), 'invalid view policy ' + JSON.stringify(policy))
}
const cleared = async () => {
  await until(async () => (await count()) === 0 && !view(), 'native worker or embedded page stayed open')
  await until(async () => (await workers()).length === 0, 'worker was not reaped by the OS')
}
const stopped = async () => {
  await cleared()
  let denied = false
  try {
    await call('open', {})
  } catch {
    denied = true
  }
  check(denied, 'inactive authority permitted activation')
}
async function run() {
  await until(() => document.querySelector('.rail-nav button'), 'desktop shell unavailable ' + location.search + ' ' + document.body.textContent.slice(0, 120), 10000)
  const {expiresAt} = await phase('short')
  step = 'load v4'
  let snapshot = await market()
  const entry = snapshot.desktopCatalog?.plugins.find(plugin => plugin.id === id)
  check(snapshot.desktopCatalog?.schemaVersion === 4 && entry, 'signed v4 absent')
  const release = entry.releases[0]
  check(snapshot.webViewVersion && release.minWebView?.[snapshot.platform], 'active WebView compatibility data is missing')
  const future = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.future-page')
  const denied = await invoke('plugin_executable_install', {id: future.id, version: release.version, grants: [{name: 'views.open'}]}).then(
    () => false,
    error => error.code === 'plugin_incompatible'
  )
  check(denied, 'signed package with an unmet engine requirement was accepted')
  step = 'install'
  await invoke('plugin_executable_install', {id, version: release.version, grants: release.permissions.map(({name, scope}) => (scope ? {name, scope} : {name}))})
  step = 'open v4'
  await open()
  check((await count()) === 1 && (await workers()).length === 1, 'worker did not start')
  await pause(Math.max(0, expiresAt * 1000 - Date.now() - 700))
  const {suspendedAcrossExpiry} = await phase('suspend')
  step = 'stop after expiry'
  await pause(Math.max(0, expiresAt * 1000 - Date.now() + 250))
  await stopped()
  const expired = Date.now() - expiresAt * 1000
  snapshot = await invoke('plugin_snapshot')
  check(snapshot.desktopInstalled.find(item => item.id === id)?.authorityIssue === 'expired', 'missing expired diagnostic')
  await phase('long')
  step = 'renew'
  snapshot = await market()
  check(snapshot.desktopCatalog?.revision === 2, 'same-epoch renewal failed')
  await open()
  await phase('fence')
  step = 'new epoch fence'
  snapshot = await market()
  check(snapshot.desktopCatalog == null && snapshot.desktopInstalled.find(item => item.id === id)?.authorityIssue === 'trustChanged', 'new epoch did not quarantine')
  await stopped()
  await phase('rotated')
  step = 'rotation recovery'
  snapshot = await market()
  check(snapshot.desktopCatalog?.epoch === 2 && snapshot.desktopCatalog?.revision === 1, 'matching rotation did not restore authority')
  await open()
  step = 'recover from abnormal exit'
  await phase('crash')
  await cleared()
  check(document.querySelector('.rail-nav button'), 'main app stopped with worker')
  await open()
  await phase('revoked')
  step = 'revoke'
  snapshot = await market()
  check(snapshot.desktopCatalog?.revision === 2 && snapshot.desktopInstalled.find(item => item.id === id)?.revoked, 'signed revocation missing')
  await stopped()
  check(document.querySelector('.rail-nav button'), 'main app stopped with plugin')
  const environment = await invoke('diagnostic_environment')
  check(environment?.webviewVersion, 'native engine version is missing')
  return {expired, suspendedAcrossExpiry, policy, environment, engineCompatibility: snapshot.webViewVersion, mirrorRotation: true, revocation: true, abnormalExitRecovered: true, workerCount: await count(), pageClosed: !view()}
}
if (!new URLSearchParams(location.search).has('window'))
  setTimeout(
    () =>
      void run()
        .catch(error => ({
          error: `${step}: ${error?.message ?? JSON.stringify(error)}`,
          stack: error?.stack
        }))
        .then(report => fetch('/__qa/report', {method: 'POST', body: JSON.stringify(report)})),
    100
  )
