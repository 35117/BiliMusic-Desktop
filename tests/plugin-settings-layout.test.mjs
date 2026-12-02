import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

const source = path => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

test('installation dialogs keep their header and actions outside a keyboard-scrollable region', () => {
  const dialog = source('shared/CollectionDialog.tsx')
  const css = source('styles/collections.css')
  const region = source('shared/DialogScrollRegion.tsx')
  assert.match(dialog, /<\/header>[\s\S]+<DialogScrollRegion label=\{scrollLayout.label\} initialFocus>[\s\S]+<\/DialogScrollRegion>\s+<footer/)
  assert.match(region, /tabIndex=\{0\}[^>]*onKeyDown=\{scroll\}/)
  assert.match(css, /\.dialog-scroll-layer[^{}]+\{[^}]*height:var\(--visible-height,100vh\)[^}]*grid-template-rows:minmax\(0,1fr\)[^}]*--safe-area-bottom/)
  assert.match(css, /\.dialog-scroll-layer > \.dialog-scroll-panel\s*\{[^}]*display:flex;flex-direction:column[^}]*max-height:100%/)
  assert.match(css, /\.dialog-scroll-panel > header,\.dialog-scroll-panel > \.dialog-scroll-footer\s*\{ flex:none;/)
  assert.match(css, /\.dialog-scroll-body\s*\{[^}]*flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain[^}]*-webkit-overflow-scrolling:touch/)
  for (const component of ['features/plugins/PluginPermissionDialog.tsx', 'features/settings/PluginInstallPlan.tsx']) {
    const code = source(component)
    assert.match(code, /<CollectionDialog[\s\S]+scrollLayout=\{\{/)
    assert.match(code, /footer:[\s\S]+取消[\s\S]+className="collection-primary"/)
  }
  assert.match(source('features/settings/ExtensionsSettings.tsx'), /<\/header>\s+<DialogScrollRegion label="插件介绍">[\s\S]+<\/DialogScrollRegion>[\s\S]+<footer className="plugin-detail-actions"/)
})

test('diagnostics actions live inside the default-closed shared disclosure', () => {
  const disclosure = source('features/settings/DiagnosticsSettings.tsx').split('export function DiagnosticsSettings')[1]
  assert.match(disclosure, /<SettingsDisclosure icon=\{<\w+ \/>\} title="诊断记录"[^>]*>[\s\S]+查看记录[\s\S]+复制播放诊断[\s\S]+复制设备环境[\s\S]+role="status"[\s\S]+<\/SettingsDisclosure>/)
})

test('download settings expose only folder-capable platforms and never link to downloads', () => {
  const settings = source('features/settings/SettingsView.tsx')
  assert.match(settings, /desktopDownloadDirectory = !isMobile && inDesktopShell/)
  assert.match(settings, /\{isAndroid \? \(\s*<SettingsDisclosure icon=\{<\w+ \/>\} title="下载目录"[\s\S]+<AndroidDownloadDestinationField \/>[\s\S]+desktopDownloadDirectory && \([\s\S]+<strong>下载目录<\/strong>[\s\S]+chooseDirectory/)
  assert.doesNotMatch(settings + source('features/downloads/AndroidDownloadDestination.tsx'), /onOpenDownloads|查看下载|已下载音乐/)
})

test('safe mode and plugin refresh use styled controls with accessible busy feedback', () => {
  const settings = source('features/settings/ExtensionsSettings.tsx')
  assert.match(settings, /<button className="plugin-secondary"[^>]*aria-pressed=\{enabled\}[^>]*>[\s\S]+开启插件安全模式/)
  assert.match(settings, /<button[^>]+className="plugin-refresh"[^>]+aria-label="刷新诊断" title="刷新诊断" disabled=\{refreshing \|\| saving\}[^\n]*\n\s*<RefreshCw[^>]+refreshing \? 'spin'/)
  assert.match(source('features/settings/extensions-settings.css'), /\.extension-settings \.plugin-secondary\s*\{[^}]*border:1px solid var\(--line\)[^}]*background:var\(--panel\)/)
  for (const component of ['MyView.tsx', 'ExtensionsSettings.tsx']) assert.match(source(`features/settings/${component}`), /className="settings-card settings-navigation /)
})
