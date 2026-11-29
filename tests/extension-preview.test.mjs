import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test from 'node:test'
import {build} from 'esbuild'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'

const require = createRequire(import.meta.url)
const {
  outputFiles: [previewBundle]
} = await build({
  entryPoints: ['src/features/settings/ExtensionDailyPreview.tsx'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  packages: 'external',
  loader: {'.css': 'empty'}
})
const module = {exports: {}}
new Function('module', 'require', previewBundle.text)(module, require)
const {ExtensionDailyPreview} = module.exports
const card = /<span class="explore-card explore-daily"><span class="explore-card-mark explore-date" aria-hidden="true"><strong>\d{2}<\/strong><small>\d{2}月<\/small>/
const opensSearch = () => {}

function preview(enabled, onOpen, open = true) {
  return renderToStaticMarkup(createElement(ExtensionDailyPreview, {enabled, onOpen, open}))
}

test('daily recommendation shows the real exploration card when its plugin details open', () => {
  for (const enabled of [false, true]) {
    const html = preview(enabled, opensSearch)
    assert.match(html, card)
    assert.match(html, /搜索首页预览/)
    assert.doesNotMatch(html, /data-focus="explore-daily"/)
  }
  assert.equal(preview(false, opensSearch, false), '')
})

test('only an enabled daily recommendation leads to the search page', () => {
  const disabled = preview(false, opensSearch)
  assert.match(disabled, /aria-disabled="true"/)
  assert.match(disabled, /搜索首页预览 · 启用后可前往/)

  const enabled = preview(true, opensSearch)
  assert.match(enabled, /aria-disabled="false"/)
  assert.match(enabled, /搜索首页预览 · 点击前往/)
  assert.match(enabled, /aria-label="前往搜索首页查看每日推荐"/)
})

test('car preview stays a picture without a search stage hook', () => {
  const html = preview(true)
  assert.match(html, card)
  assert.match(html, /class="extension-preview-frame"/)
  assert.doesNotMatch(html, /extension-preview-link|aria-disabled/)
})
