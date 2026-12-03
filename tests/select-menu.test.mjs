import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'

const output = await build({
  entryPoints: ['src/shared/Select.tsx'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  packages: 'external',
  loader: {'.css': 'empty'}
})
const module = {exports: {}}
new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
const {Select} = module.exports
const options = [
  {value: 'bug', label: '问题反馈'},
  {value: 'suggestion', label: '功能建议'},
  {value: 'copyright', label: '版权与权利', disabled: true}
]
const render = props => renderToStaticMarkup(createElement(Select, {label: '类型', value: 'suggestion', options, 'data-focus': 'feedback-type', onChange() {}, ...props}))

test('the select has a focusable combobox trigger and shows the controlled value', () => {
  const html = render({id: 'feedback-type'})
  assert.match(html, /<button[^>]*id="feedback-type"[^>]*role="combobox"/)
  assert.match(html, /data-focus="feedback-type"/)
  assert.match(html, /aria-label="类型" aria-haspopup="listbox" aria-expanded="false"/)
  assert.match(html, /功能建议/)
  assert.doesNotMatch(html, /role="(?:listbox|option)"|<select/)
})

test('disabled and empty selects cannot open and unknown selections use the placeholder', () => {
  assert.match(render({disabled: true}), /<button[^>]*disabled=""/)
  assert.match(render({options: options.slice(-1)}), /<button[^>]*disabled=""/)
  assert.match(render({value: 'missing', placeholder: '请选择'}), /请选择/)
})
