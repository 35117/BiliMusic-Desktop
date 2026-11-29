import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {webcrypto} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {build} from 'esbuild'
import {mockIPC, clearMocks} from '@tauri-apps/api/mocks'

const service = await build({
  entryPoints: ['src/services/desktopWindow.ts'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  plugins: [
    {
      name: 'platform',
      setup(b) {
        b.onResolve({filter: /^\.\/platform$/}, () => ({path: 'platform', namespace: 'test'}))
        b.onLoad({filter: /.*/, namespace: 'test'}, () => ({contents: 'export const isMobile = globalThis.testMobile === true'}))
      }
    }
  ]
})
const domain = await build({entryPoints: ['src/domain/windowChrome.ts'], bundle: true, write: false, format: 'cjs', platform: 'node'})

function load(built) {
  const module = {exports: {}}
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  return module.exports
}

/** Fresh module per test: `nativeDesktop` is decided once at import time. */
function setup({mobile = false, userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', native = true} = {}) {
  const original = {
    isTauri: globalThis.isTauri,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    window: globalThis.window
  }
  globalThis.isTauri = native
  globalThis.testMobile = mobile
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {userAgent}})
  globalThis.window = {crypto: webcrypto}
  const calls = []
  let fullscreen = false
  mockIPC((command, args) => {
    calls.push({command, args})
    if (command === 'plugin:window|is_maximized') return globalThis.testMaximized === true
    if (command === 'plugin:window|is_fullscreen') return fullscreen
    if (command === 'plugin:window|set_fullscreen') fullscreen = args.value
    if (command === 'plugin:event|listen') return 1
  })
  window.__TAURI_INTERNALS__.metadata = {currentWindow: {label: 'main'}}
  const module = load(service)
  return {
    module,
    calls,
    restore() {
      clearMocks()
      globalThis.isTauri = original.isTauri
      globalThis.testMobile = undefined
      globalThis.testMaximized = undefined
      if (original.navigator) Object.defineProperty(globalThis, 'navigator', original.navigator)
      else delete globalThis.navigator
      globalThis.window = original.window
    }
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('desktop platform detection separates macOS traffic lights from Windows and Linux', () => {
  const chrome = load(domain)
  assert.equal(chrome.desktopPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'macos')
  assert.equal(chrome.desktopPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux')
  assert.equal(chrome.desktopPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows')
  assert.equal(chrome.desktopPlatform('Mozilla/5.0 (Linux; Android 14)'), 'windows')
  assert.deepEqual(chrome.windowControlOrder('macos'), ['close', 'minimize', 'toggle-fullscreen'])
  assert.deepEqual(chrome.windowControlOrder('windows'), ['minimize', 'toggle-maximize', 'close'])
  assert.deepEqual(chrome.windowControlOrder('linux'), ['minimize', 'toggle-maximize', 'close'])
  assert.equal(chrome.windowControlsOnLeft('macos'), true)
  assert.equal(chrome.windowControlsOnLeft('linux'), false)
  assert.equal(chrome.windowControlLabel('toggle-maximize', false), '最大化窗口')
  assert.equal(chrome.windowControlLabel('toggle-maximize', true), '还原窗口')
  assert.equal(chrome.windowControlLabel('toggle-fullscreen', false), '进入全屏')
  assert.equal(chrome.windowControlLabel('toggle-fullscreen', true), '退出全屏')
})

test('desktop controls call the authorized main-window commands in order', async () => {
  const {module, calls, restore} = setup()
  try {
    assert.equal(module.desktopChrome, true)
    await module.minimizeMainWindow()
    await module.toggleMaximizeMainWindow()
    await module.closeMainWindow()
    assert.deepEqual(
      calls.map(call => call.command),
      ['plugin:window|minimize', 'plugin:window|toggle_maximize', 'plugin:window|close']
    )
    for (const call of calls) assert.deepEqual(call.args, {label: 'main'})
  } finally {
    restore()
  }
})

test('the maximize state follows resizes and the listener stops on cleanup', async () => {
  const {module, calls, restore} = setup()
  try {
    globalThis.testMaximized = true
    const states = []
    const stop = module.watchWindowExpanded(value => states.push(value))
    await settle()
    assert.deepEqual(states, [true])
    assert.ok(calls.some(call => call.command === 'plugin:window|is_maximized'))
    assert.ok(calls.some(call => call.command === 'plugin:event|listen'))
    stop()
    await settle()
    assert.ok(calls.some(call => call.command === 'plugin:event|unlisten'))
  } finally {
    restore()
  }
})

test('the macOS green control enters and exits native fullscreen', async () => {
  const {module, calls, restore} = setup({userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'})
  try {
    const states = []
    const stop = module.watchWindowExpanded(value => states.push(value))
    await settle()
    const resize = calls.find(call => call.command === 'plugin:event|listen' && call.args.event === 'tauri://resize')
    assert.ok(resize)
    const emitResize = () =>
      window.__TAURI_INTERNALS__.runCallback(resize.args.handler, {
        payload: {width: 1280, height: 720}
      })
    await module.toggleFullscreenMainWindow()
    emitResize()
    await settle()
    await module.toggleFullscreenMainWindow()
    emitResize()
    await settle()
    stop()
    await settle()
    assert.deepEqual(states, [false, true, false])
    assert.deepEqual(
      calls.filter(call => call.command === 'plugin:window|set_fullscreen').map(call => call.args),
      [
        {label: 'main', value: true},
        {label: 'main', value: false}
      ]
    )
    assert.ok(!calls.some(call => call.command === 'plugin:window|is_maximized' || call.command === 'plugin:window|toggle_maximize'))
  } finally {
    restore()
  }
})

test('mobile omits desktop chrome and non-Tauri browsers issue no window commands', async () => {
  const mobile = setup({mobile: true})
  try {
    assert.equal(mobile.module.desktopChrome, false)
    await mobile.module.minimizeMainWindow()
    await mobile.module.toggleMaximizeMainWindow()
    await mobile.module.toggleFullscreenMainWindow()
    await mobile.module.closeMainWindow()
    mobile.module.watchWindowExpanded(() => {})()
    assert.deepEqual(mobile.calls, [])
  } finally {
    mobile.restore()
  }

  const browser = setup({native: false})
  try {
    assert.equal(browser.module.desktopChrome, true)
    await browser.module.minimizeMainWindow()
    await browser.module.toggleMaximizeMainWindow()
    await browser.module.toggleFullscreenMainWindow()
    await browser.module.closeMainWindow()
    assert.deepEqual(browser.calls, [])
  } finally {
    browser.restore()
  }
})

test('the shell drops the system header and grants every command the titlebar uses', async () => {
  const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'))
  assert.equal(config.app.windows.find(entry => entry.label === 'main')?.decorations, false)
  const capability = JSON.parse(await readFile('src-tauri/capabilities/desktop-window-controls.json', 'utf8'))
  assert.deepEqual(capability.windows, ['main'])
  assert.deepEqual(capability.platforms, ['macOS', 'windows', 'linux'])
  for (const permission of [
    'core:window:allow-minimize',
    'core:window:allow-toggle-maximize',
    // The drag region's own double-click handler.
    'core:window:allow-internal-toggle-maximize',
    'core:window:allow-close',
    'core:window:allow-start-dragging',
    'core:window:allow-is-maximized'
  ]) {
    assert.ok(capability.permissions.includes(permission), `${permission} is missing`)
  }
  const fullscreen = JSON.parse(await readFile('src-tauri/capabilities/desktop-fullscreen.json', 'utf8'))
  assert.deepEqual(fullscreen.windows, ['main'])
  assert.deepEqual(fullscreen.platforms, ['macOS'])
  assert.deepEqual(fullscreen.permissions, ['core:window:allow-is-fullscreen', 'core:window:allow-set-fullscreen'])
})

test('the compact window controls leave the browsing toolbar in the content stage', async () => {
  const titlebar = await readFile('src/shared/DesktopTitleBar.tsx', 'utf8')
  assert.match(titlebar, /className="desktop-titlebar-drag" data-tauri-drag-region/)
  assert.match(titlebar, /className="desktop-window-controls"/)
  assert.doesNotMatch(titlebar, /SearchField|AccountControl|brand|<img/)
  const shell = await readFile('src/app/App.tsx', 'utf8')
  assert.match(shell, /<DesktopTitleBar \/>/)
  assert.match(shell, /className="stage-route-frame"[\s\S]*?<form className=\{`topbar[\s\S]*?<SearchField[\s\S]*?<AccountControl/)
})

test('the lyric backdrop reaches the top while lyrics and queue controls clear the titlebar', async () => {
  const css = await readFile('src/styles/desktop-titlebar.css', 'utf8')
  assert.match(css, /--desktop-titlebar-height:\s*30px/)
  assert.match(css, /^\.desktop-titlebar \{[^}]*background:\s*transparent/m)
  assert.match(css, /\.desktop-titlebar \+ \.app-shell\s*\{\s*padding-top:\s*var\(--desktop-titlebar-height\)/)
  assert.match(css, /\.app-shell > :is\(\.queue-drawer, \.sidebar-resize-handle\),\s*[^{}]+\{\s*top:\s*var\(--desktop-titlebar-height\)/)
  assert.match(css, /\.desktop-lyrics-surface > \.lyrics-view\s*\{\s*top:\s*var\(--desktop-titlebar-height\)/)
  assert.doesNotMatch(css, /\.desktop-lyrics-surface\s*\{[^}]*top:/)
  const motion = await readFile('src/styles/interaction-motion.css', 'utf8')
  assert.match(motion, /\.desktop-lyrics-surface\s*\{[^}]*inset:\s*0/)
})

test('mini player restore keeps the configured decorations during upgrade', async () => {
  const miniPlayer = await readFile('src-tauri/src/mini_player.rs', 'utf8')
  assert.match(miniPlayer, /\.find\(\|config\| config\.label == window\.label\(\)\)[\s\S]+?set_decorations\(config\.decorations\)/)
  assert.doesNotMatch(miniPlayer, /set_decorations\(normal\.decorated\)/)
})
