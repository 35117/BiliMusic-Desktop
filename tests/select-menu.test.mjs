import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'

const output = await build({
  entryPoints: ['src/shared/SelectMenu.tsx'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  loader: {'.css': 'empty'},
  plugins: [
    {
      name: 'select-menu-boundaries',
      setup(builder) {
        const mocks = {
          menu: 'export const ActionMenu=props=>{globalThis.selectMenuProps=props;return globalThis.selectMenuReact.createElement("div",{"data-panel-role":props.panelRole,"data-trigger-class":props.triggerClassName,"data-match-width":props.matchTriggerWidth},globalThis.selectMenuReact.createElement("button",{"aria-haspopup":props.panelRole,"aria-label":props.label,className:props.triggerClassName,disabled:props.disabled},props.icon),props.children(()=>{}))}',
          icons: 'export const Check=()=>null;export const ChevronDown=()=>null'
        }
        builder.onLoad({filter: /.*/, namespace: 'mock'}, ({path}) => ({contents: mocks[path]}))
        builder.onResolve({filter: /^\.\/ActionMenu$/}, () => ({path: 'menu', namespace: 'mock'}))
        builder.onResolve({filter: /^lucide-react$/}, () => ({path: 'icons', namespace: 'mock'}))
      }
    }
  ]
})

const options = [
  {value: 'bug', label: '问题反馈'},
  {value: 'suggestion', label: '功能建议'},
  {value: 'copyright', label: '版权与权利', disabled: true}
]

function render({value = 'suggestion', disabled = false} = {}) {
  globalThis.selectMenuReact = React
  const module = {exports: {}}
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  return {
    html: renderToStaticMarkup(React.createElement(module.exports.SelectMenu, {label: '类型', value, options, onChange() {}, disabled})),
    props: globalThis.selectMenuProps
  }
}

test('a select renders as a listbox trigger instead of a native popup', () => {
  const {html, props} = render()
  assert.match(html, /aria-haspopup="listbox"/)
  assert.match(html, /aria-label="类型"/)
  assert.match(html, /class="select-menu-trigger"/)
  assert.match(html, /功能建议/)
  assert.doesNotMatch(html, /<select/)
  assert.equal(props.panelRole, 'listbox')
  assert.equal(props.matchTriggerWidth, true)
})

test('select options expose selection and disabled state', () => {
  const {html} = render()
  assert.match(html, /role="option"(?=[^>]*aria-selected="false")[^>]*>(?:<span[^>]*>|)问题反馈/)
  assert.match(html, /role="option"(?=[^>]*aria-selected="true")[^>]*>(?:<span[^>]*>|)功能建议/)
  assert.match(html, /role="option"(?=[^>]*aria-selected="false")(?=[^>]*disabled="")[^>]*>(?:<span[^>]*>|)版权与权利/)
})

test('a disabled select disables the trigger', () => {
  assert.match(render({disabled: true}).html, /<button[^>]*class="select-menu-trigger"[^>]*disabled=""/)
})

test('the option matcher accepts bare and span-wrapped labels without overmatching', () => {
  const pattern = /role="option"(?=[^>]*aria-selected="false")[^>]*>(?:<span[^>]*>|)问题反馈/
  const option = label => `<div role="option" aria-selected="false">${label}</div>`
  assert.match(option('问题反馈'), pattern)
  assert.match(option('<span class="icon">问题反馈</span>'), pattern)
  assert.doesNotMatch(option('功能建议'), pattern)
  assert.doesNotMatch('<div role="option" aria-selected="true">问题反馈</div>', pattern)
  // A long run of tag characters must stay linear instead of backtracking.
  assert.match(option(`<span ${'a'.repeat(20000)}>问题反馈</span>`), pattern)
})
