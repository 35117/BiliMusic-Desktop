import {invoke} from '@tauri-apps/api/core'
import {dismissEmbeddedView, useEmbeddedExtensionView} from '/src/features/plugins/embeddedView'
import {usePluginStore} from '/src/services/pluginRegistry'

const reportOrigin = import.meta.env.VITE_BILIMUSIC_PLUGIN_QA_REPORT ?? location.origin
const layout = import.meta.env.VITE_BILIMUSIC_PLUGIN_QA_LAYOUT
const android = import.meta.env.TAURI_ENV_PLATFORM === 'android'
const harmony = import.meta.env.VITE_BILIMUSIC_PLATFORM === 'ohos'
const useTrustedClick = android || harmony
const checkBusiness = import.meta.env.VITE_BILIMUSIC_QA_BUSINESS === '1'
const checkPlayback = import.meta.env.VITE_BILIMUSIC_QA_PLAYBACK === '1'
const fixtureFileInput = import.meta.env.VITE_BILIMUSIC_QA_FILE_INPUT_FIXTURE === '1'
const platform = layout === 'car' ? 'car' : harmony ? 'harmony' : android ? 'android' : 'ios'
const reportUrl = path => new URL(path, reportOrigin)
const id = 'native-qa.page'
const call = (command, args = null, pluginId = id) =>
  invoke('extension_dispatch', {
    pluginId,
    kind: 'command',
    payload: {id: command, args, context: {trigger: 'menu', userInitiated: true}}
  })
const view = () => useEmbeddedExtensionView.getState().current
const count = () => invoke('fixture_runtime_instances')
const verify = (condition, message) => {
  if (!condition) throw Error(message)
}
async function until(probe, message) {
  const deadline = performance.now() + 10000
  while (performance.now() < deadline) {
    const result = await probe()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 60))
  }
  throw Error(message)
}

async function measureArtwork(entry) {
  const {version, permissions} = entry.releases[0]
  await invoke('plugin_executable_install', {id: entry.id, version, grants: permissions.map(({name, scope}) => (scope ? {name, scope} : {name}))})
  const stats = () => invoke('fixture_artwork_state')
  const settled = () => until(async () => (await stats()).every(value => value === 0), '封面资源未回收')
  const open = async input => {
    const handle = await call('open', input, entry.id)
    await until(() => view()?.view === handle, '封面验收页面未打开')
    return handle
  }
  const read = async () => {
    const report = await until(() => call('read', null, entry.id), '封面验收页面未响应')
    verify(!report.error, report.error)
    return report
  }
  const close = async () => {
    dismissEmbeddedView(false, false)
    await settled()
  }
  await settled()
  await open({long: true})
  const long = await read()
  await fetch(reportUrl('/__qa/screenshot/artwork'), {method: 'POST'})
  verify(long.rows === 300, '长列表行数不一致')
  const samples = long.samples.slice().sort((a, b) => a - b)
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
  verify(samples.length === 25 && p95 <= 100, '长列表交互 P95 超出 100 毫秒 ' + p95)
  const resident = await stats()
  verify(resident[0] > 0 && resident[1] === 1 && resident[3] === 1, '封面未进入原生资源预算')
  await open({foreign: long.legacy})
  const isolated = await read()
  verify(isolated.foreign === false && isolated.denied === null, '图片授权跨出页面或网络范围')
  await close()
  for (let cycle = 0; cycle < 50; cycle++) {
    await open({slowKey: 'cycle-' + cycle})
    await read()
    await close()
  }
  await open({slowKey: 'account'})
  await until(async () => (await stats())[2] > 0, '账号切换夹具没有在途资源')
  const before = await invoke('account_session')
  await invoke('fixture_account', {uid: 900001})
  window.dispatchEvent(new Event('bilimusic-account-changed'))
  const after = await invoke('account_session')
  verify(before !== after, '测试会话未变化')
  await settled()
  return {cycles: 50, long, p95, resident, isolated, final: await stats(), accountChanged: true}
}

async function measureFault(entries) {
  for (const {id, releases} of entries) await invoke('plugin_executable_install', {id, version: releases[0].version, grants: []})
  const [loop, ping] = entries.map(entry => entry.id)
  const active = await count()
  let finished = false
  const started = performance.now()
  const result = call('loop', null, loop)
    .then(
      () => null,
      error => error.code
    )
    .finally(() => {
      finished = true
    })
  await until(async () => (await count()) > active, '失控插件没有启动')
  const frame = performance.now()
  await new Promise(resolve => requestAnimationFrame(resolve))
  const frameMs = performance.now() - frame
  const pingResult = await call('ping', null, ping)
  verify(pingResult === 'responsive' && !finished, '第二个插件等待了失控插件')
  const code = await result
  verify(code === 'timeout', '耗尽执行预算后未返回超时 ' + code)
  const elapsedMs = performance.now() - started
  verify(frameMs < 500 && elapsedMs < 3500, '失控插件拖延了主应用或执行中断')
  for (const id of [loop, ping]) await invoke('plugin_set_enabled', {id, enabled: false})
  await invoke('extension_active')
  await until(async () => (await count()) === 0, '故障验收结束后插件实例未释放')
  return {code, elapsedMs, frameMs, otherPluginResponsive: true}
}

async function measurePlaybackIsolation(entries) {
  const player = harmony ? 'ohos-player' : android ? 'android-player' : 'ios-player'
  const playback = operation => 'plugin:' + player + '|' + operation
  const id = 'qa-native-playback'
  const snapshot = () => invoke(playback('snapshot'))
  const control = action => invoke(playback('control'), {action})
  const metadata = {id, title: 'Plugin isolation fixture', artist: 'Local QA', durationSeconds: 25}
  const url = reportUrl('/__qa/audio.wav').href
  try {
    const track = {...metadata, source: {provider: 'bilibili', bvid: 'BV1QAfake001', cid: 1, page: 1}}
    if (!harmony) await invoke(playback('control'), {action: 'prepare', id, track})
    await invoke(playback('play'), {...metadata, track, url, position: 0, volume: 0, playing: true}).catch(error => {
      throw Error('Native playback ' + url + ': ' + (error.message ?? error))
    })
    const before = await until(async () => {
      const state = await snapshot()
      if (state.error) throw Error('Native playback: ' + state.error)
      return state.id === id && state.status === 'playing' && state.position > 0 ? state.position : false
    }, '测试音轨未开始播放')
    const fault = await measureFault(entries)
    const after = await snapshot()
    verify(after.id === id && after.status === 'playing' && after.position - before >= 0.5, '插件超时期间原生播放没有推进 ' + JSON.stringify(after))
    await control('pause')
    await until(async () => (await snapshot()).status === 'paused', '插件故障后原生播放无法暂停')
    await control('resume')
    await until(async () => (await snapshot()).status === 'playing', '插件故障后原生播放无法恢复')
    return {...fault, playback: {player, before, after: after.position, pauseAndResume: true}}
  } finally {
    await control('stop').catch(() => {})
  }
}

let step = 'startup'
const platformChecks = {}
async function run() {
  await until(() => document.querySelector(layout === 'car' ? 'main.large-main' : 'main.content-stage'), '应用主界面未启动')
  step = 'signed catalog'
  const snapshot = await invoke('plugin_market_refresh')
  const release = snapshot.desktopCatalog?.plugins.find(plugin => plugin.id === id)?.releases[0]
  verify(snapshot.platform === platform && snapshot.executableHost && release?.platforms.includes(platform), '未加载当前平台的可执行插件目录')
  const install = (id, version, name) => invoke('plugin_executable_install', {id, version, grants: [{name}]})
  const codeOf = promise =>
    promise.then(
      () => null,
      error => error.code
    )
  const future = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.future-page')
  verify(snapshot.webViewVersion && release.minWebView?.[platform], '缺少当前 WebView 和签名包的页面版本信息')
  verify((await codeOf(install(future.id, future.releases[0].version, 'views.open'))) === 'plugin_incompatible', '宿主接受了当前引擎无法运行的签名包')
  const ranking = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.ranking')
  platformChecks.engineCompatibility = snapshot.webViewVersion
  const optional = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.optional-page')
  step = 'optional WebView capability'
  verify(await usePluginStore.getState().refresh(), '宿主市场没有取得兼容性状态')
  await invoke('plugin_executable_install', {id: optional.id, version: optional.releases[0].version, grants: []})
  const result = await call('check', null, optional.id)
  verify(result.code === 'unsupported' && result.page?.available === false && result.page?.reason === 'webview_incompatible', '可选页面没有在统一能力接口正确降级 ' + JSON.stringify(result))
  platformChecks.optionalWebViewDegraded = true
  await invoke('plugin_set_enabled', {id: optional.id, enabled: false})
  await invoke('extension_active')
  await until(async () => (await count()) === 0, '关闭可选页面插件时执行实例未回收')
  const fault = ['native-qa.loop', 'native-qa.ping'].map(id => snapshot.desktopCatalog.plugins.find(plugin => plugin.id === id))
  if (fault.every(Boolean)) {
    step = 'isolated interpreter timeout'
    platformChecks.fault = await (checkPlayback ? measurePlaybackIsolation(fault) : measureFault(fault))
  }
  const fileReader = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.file-reader')
  if (fileReader) {
    step = 'system file selection'
    const {version, permissions} = fileReader.releases[0]
    await invoke('plugin_executable_install', {id: fileReader.id, version, grants: permissions.map(({name, scope}) => ({name, scope}))})
    let readError
    const reading = call('read', null, fileReader.id).catch(error => {
      readError = error
    })
    const button = await until(() => {
      if (readError) throw Error('文件读取请求失败 ' + JSON.stringify(readError))
      return document.querySelector('[aria-label="选择文件"] button[type="submit"]')
    }, '宿主文件对话框未打开')
    if (fixtureFileInput) {
      const input = button.form.querySelector('input[type=file]')
      const transfer = new DataTransfer()
      transfer.items.add(new File(['ABCDE'], 'BiliMusic-QA.txt', {type: 'text/plain'}))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', {bubbles: true}))
    } else {
      const rect = button.getBoundingClientRect()
      const click = {x: (rect.left + rect.width / 2) * devicePixelRatio, y: (rect.top + rect.height / 2) * devicePixelRatio}
      const selected = await fetch(reportUrl('/__qa/file-select'), {method: 'POST', body: JSON.stringify({click})})
      verify(selected.ok, await selected.text())
    }
    const file = await reading
    verify(file.name === 'BiliMusic-QA.txt' && file.size === 5 && file.bytes.join(',') === '66,67,68' && !file.pathExposed && file.released, JSON.stringify(file))
    platformChecks.fileRead = {...file, selection: fixtureFileInput ? 'fixture-input' : 'native-picker'}
    await invoke('plugin_set_enabled', {id: fileReader.id, enabled: false})
    await invoke('extension_active')
    await until(async () => (await count()) === 0, '关闭文件验收插件时执行实例未回收')
  }
  const clipboard = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.clipboard')
  if (clipboard) {
    step = 'iOS native clipboard'
    const {version, permissions} = clipboard.releases[0]
    await invoke('plugin_executable_install', {id: clipboard.id, version, grants: permissions.map(({name, scope}) => ({name, scope}))})
    const result = await call('roundtrip', null, clipboard.id)
    verify(result.value === 'BiliMusic QA · 剪贴板' && Object.values(result.capabilities).every(cap => cap.available && cap.granted), JSON.stringify(result))
    platformChecks.clipboard = {textRoundtrip: true, capabilities: result.capabilities}
    await invoke('plugin_set_enabled', {id: clipboard.id, enabled: false})
    await invoke('extension_active')
    await until(async () => (await count()) === 0, '关闭剪贴板验收插件时执行实例未回收')
  }
  if (ranking) {
    step = 'author platforms and device capabilities'
    const desktopOnly = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.desktop-only')
    verify((await codeOf(install(desktopOnly.id, desktopOnly.releases[0].version, 'views.contribute'))) === 'plugin_incompatible', '原生宿主接受了作者仅开放给桌面的包')
    platformChecks.rejectedDesktopOnly = true
    await install(ranking.id, ranking.releases[0].version, 'views.contribute')
    verify((await call('show', null, ranking.id)) === 'ranking-ready', '无需自定义页面的插件未能执行')
    platformChecks.acceptedRanking = true
    await invoke('plugin_set_enabled', {id: ranking.id, enabled: false})
    await invoke('extension_active')
    await until(async () => (await count()) === 0, '榜单插件关闭后仍在运行')
    if (!snapshot.executablePermissions.includes('views.open')) {
      verify((await codeOf(install(id, release.version, 'views.open'))) === 'plugin_incompatible', '宿主在缺少独立页面时安装了依赖该能力的插件')
      return {...platformChecks, rejectedRequiredPage: true, layout, environment: await invoke('diagnostic_environment')}
    }
  }
  step = 'installation'
  await invoke('plugin_executable_install', {id, version: release.version, grants: [{name: 'views.open'}]})
  verify((await count()) === 0, '安装后提前激活了插件')
  step = 'open'
  const handle = await call('open', {target: reportUrl('/__qa/forbidden').href, clickProbe: useTrustedClick})
  await until(() => view()?.view === handle && document.querySelector('.embedded-extension-view'), '插件页面未进入主应用导航')
  const policy = await until(() => call('read'), '原生 WebView 插件页面未响应')
  verify(policy.bridgeIsolated && policy.stayedOnPage && ['denied', 'unavailable'].includes(policy.capture), JSON.stringify(policy))
  verify((await count()) === 1, '未创建独立执行实例')
  const viewport = document.querySelector('.embedded-extension-view')
  const bounds = viewport.getBoundingClientRect().toJSON()
  verify(bounds.width > 100 && bounds.height > 100, '插件页面未获得布局区域')
  const click = policy.clickTarget && {x: (bounds.left + policy.clickTarget.x) * devicePixelRatio, y: (bounds.top + policy.clickTarget.y) * devicePixelRatio}
  await fetch(reportUrl('/__qa/view-open'), {method: 'POST', body: JSON.stringify({click})})
  step = 'trusted interaction'
  let resized
  if (useTrustedClick) {
    await until(async () => (await call('read'))?.trustedClick, '独立插件页面没有收到原生点击')
    step = 'resize'
    viewport.style.flex = 'none'
    viewport.style.height = `${Math.round(bounds.height * 0.7)}px`
    const height = viewport.getBoundingClientRect().height
    verify(height < bounds.height, '夹具未改变插件可用高度')
    resized = await until(async () => {
      const current = await call('read')
      return current?.trustedClick && Math.abs(current.viewportHeight - height) <= 2 && current.viewportHeight
    }, '独立插件页面调整大小后未恢复布局或丢失了状态')
  }
  step = 'disable'
  await invoke('plugin_set_enabled', {id, enabled: false})
  await invoke('extension_active')
  await until(async () => (await count()) === 0 && !view(), '停用后插件资源仍处于活动状态')
  for (const name of ['daily', 'feed']) {
    const entry = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'bilimusic.' + name)
    if ((!android && !checkBusiness) || !entry) continue
    step = `migrated ${name} page`
    const release = entry.releases[0]
    const grants = release.permissions.map(({name, scope}) => (scope ? {name, scope} : {name}))
    await invoke('plugin_executable_install', {id: entry.id, version: release.version, grants})
    const handle = await call('open', null, entry.id)
    await until(() => view()?.view === handle && document.querySelector('.embedded-extension-view'), '业务插件页面没有进入应用导航')
    if (checkBusiness) {
      platformChecks.business ??= {}
      platformChecks.business[name] = await until(async () => {
        const stats = await invoke('fixture_artwork_state')
        return stats[0] > 0 && stats
      }, '业务插件的实际列表未登记封面')
    }
    await new Promise(resolve => setTimeout(resolve, 800))
    await fetch(reportUrl('/__qa/screenshot/' + name), {method: 'POST'})
    if (checkBusiness && name === 'daily') {
      const current = view()
      await invoke('extension_post_view', {instance: current.instance, view: current.view, event: 'fixtureOpenReplacement', payload: null})
      const modal = await until(() => call('fixture-modal', null, entry.id), '更换视频弹窗没有回报布局')
      await fetch(reportUrl('/__qa/screenshot/replacement'), {method: 'POST'})
      verify(modal.open && modal.results > 0 && modal.top >= -1 && modal.bottom <= modal.height + 1, '更换视频弹窗超出页面范围或缺失搜索结果 ' + JSON.stringify(modal))
      platformChecks.business.replacement = modal
    }
    await invoke('plugin_set_enabled', {id: entry.id, enabled: false})
    await invoke('extension_active')
    await until(async () => (await count()) === 0 && !view(), '业务插件页面没有退出')
  }
  const environment = await invoke('diagnostic_environment')
  if (layout === 'tablet') verify(document.documentElement.dataset.layout === 'mobile' && window.innerWidth >= 600, '未使用平板尺寸布局')
  const artwork = snapshot.desktopCatalog.plugins.find(plugin => plugin.id === 'native-qa.artwork')
  if (artwork) {
    step = 'async artwork and disposal'
    platformChecks.artwork = await measureArtwork(artwork)
  }
  return {...platformChecks, policy, bounds, environment, layout, activatedOnDemand: true, returnedToHost: true, trustedClick: useTrustedClick || undefined, resized}
}

setTimeout(
  () =>
    void run()
      .catch(error => ({...platformChecks, step, error: error?.message ?? JSON.stringify(error)}))
      .then(report => fetch(reportUrl('/__qa/report'), {method: 'POST', body: JSON.stringify(report)})),
  250
)
