import {create} from 'zustand'
import {defaultShortcuts, globalShortcutConflict, readShortcuts, shortcutActions, shortcutProblem, type Shortcut, type ShortcutAction, type ShortcutBindings} from '../domain/shortcuts'
export const shortcutMac = /Macintosh|Mac OS X/i.test(navigator.userAgent)
export const shortcutWindows = /Windows/i.test(navigator.userAgent)
export const shortcutDesktop = shortcutMac || shortcutWindows
const storageKey = 'bilimusic-shortcuts-v1'
// The older opt-in covered playback only. Enabling this setting also allows
// system-wide window shortcuts, so require a fresh choice and preserve bindings.
const globalKey = 'bilimusic-global-shortcuts-v2'
// Space is an app-wide playback key by default. The opt-out keeps native Space
// activation on focused controls for users who rely on it.
const spaceInterceptKey = 'bilimusic-space-intercept-v1'
function initial() {
  try {
    return readShortcuts(localStorage.getItem(storageKey), shortcutMac, shortcutDesktop)
  } catch {
    return defaultShortcuts(shortcutMac)
  }
}
function initialGlobal() {
  try {
    return shortcutDesktop && localStorage.getItem(globalKey) === 'true'
  } catch {
    return false
  }
}
function initialSpaceIntercept() {
  try {
    return localStorage.getItem(spaceInterceptKey) !== 'false'
  } catch {
    return true
  }
}
function persist(bindings: ShortcutBindings) {
  localStorage.setItem(storageKey, JSON.stringify({version: 1, bindings}))
}
export const useShortcutStore = create<{
  bindings: ShortcutBindings
  globalEnabled: boolean
  spaceIntercept: boolean
  setGlobalEnabled: (enabled: boolean) => string | undefined
  setSpaceIntercept: (enabled: boolean) => string | undefined
  setBinding: (action: ShortcutAction, key: Shortcut | null) => string | undefined
  reset: () => string | undefined
}>((set, get) => ({
  bindings: initial(),
  globalEnabled: initialGlobal(),
  spaceIntercept: initialSpaceIntercept(),
  setGlobalEnabled: enabled => {
    if (!shortcutDesktop) return '当前系统仅支持窗口内快捷键'
    if (enabled) {
      for (const {id} of shortcutActions) {
        const key = get().bindings[id]
        const problem = key && globalShortcutConflict(key, get().bindings, id, shortcutMac)
        if (problem) return problem
      }
    }
    try {
      localStorage.setItem(globalKey, String(enabled))
    } catch {
      return '无法保存快捷键，请重试'
    }
    set({globalEnabled: enabled})
  },
  setSpaceIntercept: enabled => {
    try {
      localStorage.setItem(spaceInterceptKey, String(enabled))
    } catch {
      return '无法保存快捷键，请重试'
    }
    set({spaceIntercept: enabled})
  },
  setBinding: (action, key) => {
    if (action === 'show' && shortcutDesktop && !get().globalEnabled) return '请先开启全局快捷键'
    if (key) {
      const problem = shortcutProblem(key, get().bindings, action, shortcutDesktop) || globalShortcutConflict(key, get().bindings, action, shortcutMac, get().globalEnabled)
      if (problem) return problem
    }
    const bindings = {...get().bindings, [action]: key}
    try {
      persist(bindings)
    } catch {
      return '无法保存快捷键，请重试'
    }
    set({bindings})
  },
  reset: () => {
    const bindings = defaultShortcuts(shortcutMac)
    try {
      persist(bindings)
    } catch {
      return '无法保存快捷键，请重试'
    }
    set({bindings})
  }
}))
window.addEventListener('storage', event => {
  if (event.key === storageKey) useShortcutStore.setState({bindings: readShortcuts(event.newValue, shortcutMac, shortcutDesktop)})
  if (event.key === globalKey) useShortcutStore.setState({globalEnabled: shortcutDesktop && event.newValue === 'true'})
  if (event.key === spaceInterceptKey) useShortcutStore.setState({spaceIntercept: event.newValue !== 'false'})
})
