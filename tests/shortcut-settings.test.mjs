import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'

const output = await build({
  entryPoints: ['src/features/settings/ShortcutSettings.tsx'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'shortcut-settings-boundaries',
      setup(builder) {
        const mocks = {
          global: 'export const suspendGlobalShortcuts=()=>{};export const useGlobalShortcutStatus=()=>({errors:{},pending:false,error:""})',
          store: 'export const shortcutMac=false;export const shortcutDesktop=globalThis.shortcutSettingsDesktop!==false;export const useShortcutStore=()=>globalThis.shortcutSettingsState',
          disclosure: 'export const SettingsDisclosure=({children})=>children',
          icons: 'export const Keyboard=()=>null;export const RotateCcw=()=>null;export const X=()=>null'
        }
        builder.onLoad({filter: /.*/, namespace: 'mock'}, ({path}) => ({contents: mocks[path]}))
        builder.onResolve({filter: /services\/globalShortcuts$/}, () => ({path: 'global', namespace: 'mock'}))
        builder.onResolve({filter: /services\/shortcuts$/}, () => ({path: 'store', namespace: 'mock'}))
        builder.onResolve({filter: /^\.\/SettingsDisclosure$/}, () => ({path: 'disclosure', namespace: 'mock'}))
        builder.onResolve({filter: /\/shared\/icons$/}, () => ({path: 'icons', namespace: 'mock'}))
      }
    }
  ]
})

const key = (code, extra = {}) => ({code, ctrl: false, meta: false, alt: false, shift: false, ...extra})
const bindings = (overrides = {}) => ({
  show: null,
  toggle: key('Space'),
  previous: null,
  next: null,
  seekBack: null,
  seekForward: null,
  volumeUp: null,
  volumeDown: null,
  listSearch: null,
  refreshSync: null,
  ...overrides
})

function render({keys = bindings(), spaceIntercept = true, desktop = true} = {}) {
  const saved = globalThis.shortcutSettingsDesktop
  globalThis.shortcutSettingsDesktop = desktop
  globalThis.shortcutSettingsState = {
    bindings: keys,
    globalEnabled: false,
    spaceIntercept,
    setGlobalEnabled() {},
    setSpaceIntercept() {},
    setBinding() {},
    reset() {}
  }
  const module = {exports: {}}
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  const html = renderToStaticMarkup(React.createElement(module.exports.ShortcutSettings))
  globalThis.shortcutSettingsDesktop = saved
  return html
}

// eslint-disable-next-line security/detect-non-literal-regexp -- the expected aria-checked value is a local literal
const switchPattern = checked => new RegExp(`<button(?=[^>]*aria-checked="${checked}")(?=[^>]*aria-labelledby="space-intercept-label")[^>]*>`)

test('the Space interception switch appears with a plain Space binding and reflects its opt-out', () => {
  const on = render()
  assert.match(on, /拦截空格操作/)
  assert.match(on, switchPattern('true'))
  const off = render({spaceIntercept: false})
  assert.match(off, switchPattern('false'))
})

test('the Space interception switch stays hidden without a plain Space binding', () => {
  assert.doesNotMatch(render({keys: bindings({toggle: key('KeyJ')})}), /拦截空格操作/)
  assert.doesNotMatch(render({keys: bindings({toggle: key('Space', {ctrl: true})})}), /拦截空格操作/)
})

test('Linux can disable Space interception without native global shortcuts', () => {
  const linux = render({desktop: false, spaceIntercept: false})
  assert.match(linux, switchPattern('false'))
  assert.doesNotMatch(linux, /id="global-shortcuts-label"/)
})
