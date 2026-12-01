import {invoke} from '@tauri-apps/api/core'
import {subscribeMediaQuery} from '../../shared/subscribeMediaQuery'
import {createExtensionTheme, selectExtensionTheme, THEME_SELECTION_EVENT, type InstalledTheme, type ThemeCandidate, type ThemeDeclaration} from './theme'

type Choice = {plugin: string; version: string; theme: ThemeDeclaration}
type Ports = {
  sources: () => Choice[]
  changed: (theme?: {plugin: string; id: string}) => void
}
const preferenceKey = 'bilimusic-extension-theme'
const id = (choice: {plugin: string; version: string; theme: {id: string}}) => `${choice.plugin}:${choice.version}:${choice.theme.id}`

export function installExtensionAppearance({sources, changed}: Ports) {
  const root = document.documentElement
  const theme = createExtensionTheme(root, document)
  const forcedColors = window.matchMedia('(forced-colors: active)')
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let [preferredPlugin, preferredId] = (localStorage.getItem(preferenceKey) ?? '').split(':')
  let enabled: Set<string> | undefined
  let applied: ThemeCandidate | undefined
  let request: {key: string} | undefined
  let disposed = false

  function prefer(plugin: string, themeId = '') {
    preferredPlugin = plugin
    preferredId = themeId
    localStorage.setItem(preferenceKey, [plugin, themeId].join(':'))
  }

  function apply(candidate: ThemeCandidate | undefined, force: boolean) {
    applied = candidate
    if (theme.apply(candidate, forcedColors.matches) || force) {
      changed(candidate && {plugin: candidate.plugin, id: candidate.theme.id})
    }
  }

  function refresh(force = true) {
    const choices = sources()
    const current = new Set(choices.map(item => item.plugin))
    const previous = enabled
    const added = previous && [...current].find(plugin => !previous.has(plugin))
    if (added) prefer(added)
    enabled = current
    const target = selectExtensionTheme(choices, preferredPlugin, preferredId)
    if (!target) {
      request = undefined
      apply(undefined, force)
      return
    }

    const key = id(target)
    const appliedKey = applied && id(applied)
    if (appliedKey === key) {
      request = undefined
      apply(applied, force)
      return
    }
    if (!choices.some(choice => id(choice) === appliedKey)) apply(undefined, force)
    if (request?.key === key) return

    const currentRequest = {key}
    request = currentRequest
    void invoke<InstalledTheme>('extension_theme', {pluginId: target.plugin, version: target.version, themeId: target.theme.id})
      .then(document => {
        if (disposed || request !== currentRequest) return
        request = undefined
        if (document.id === target.theme.id) apply({...target, theme: document}, true)
      })
      .catch(() => {
        if (request === currentRequest) request = undefined
      })
  }

  const observer = new MutationObserver(() => refresh())
  observer.observe(root, {attributes: true, attributeFilter: ['data-theme']})
  const stopForcedColors = subscribeMediaQuery(forcedColors, () => refresh())
  const stopReducedMotion = subscribeMediaQuery(reducedMotion, () => refresh())
  const choose = (event: Event) => {
    const choice = (event as CustomEvent<{plugin: string; themeId: string}>).detail
    if (choice && sources().some(item => item.plugin === choice.plugin && item.theme.id === choice.themeId)) {
      prefer(choice.plugin, choice.themeId)
      refresh()
    }
  }
  window.addEventListener(THEME_SELECTION_EVENT, choose)

  return {
    refresh,
    stop() {
      disposed = true
      request = undefined
      observer.disconnect()
      stopForcedColors()
      stopReducedMotion()
      window.removeEventListener(THEME_SELECTION_EVENT, choose)
      theme.clear()
    }
  }
}
