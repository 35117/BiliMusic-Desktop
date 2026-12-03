import {supportsSafeAreaTweak} from '../../services/platform'
import {isPluginActive, usePluginStore, type PluginSnapshot} from '../../services/pluginRegistry'
import {applySafeAreaTweak, clearSafeAreaTweak, readSafeAreaTweak, writeSafeAreaTweak, zeroSafeAreaTweak, type SafeAreaTweak} from '../../services/safeArea'
import {useDesktopExtensions, type InstalledExtension} from './host'

function safeAreaContribution(extension: InstalledExtension, snapshot: PluginSnapshot | undefined) {
  const {manifest} = extension
  const installed = snapshot?.installed.find(item => item.package.id === manifest.id && item.package.version === manifest.version)
  if (supportsSafeAreaTweak && isPluginActive(installed)) return manifest.contributes?.deviceLayout?.safeArea
}

export function activeSafeAreaContribution(plugin: string, extensions: InstalledExtension[], snapshot: PluginSnapshot | undefined) {
  const extension = extensions.find(({manifest}) => manifest.id === plugin)
  return extension && safeAreaContribution(extension, snapshot)
}

let saved: SafeAreaTweak | undefined
const safeAreaListeners = new Set<() => void>()

export function subscribeSafeAreaTweak(listener: () => void) {
  safeAreaListeners.add(listener)
  return () => {
    safeAreaListeners.delete(listener)
  }
}

function updateSavedSafeArea(tweak: SafeAreaTweak) {
  saved = tweak
  safeAreaListeners.forEach(listener => listener())
}
export function savedSafeAreaTweak() {
  saved ??= readSafeAreaTweak()
  return saved
}

export function editSafeArea(plugin: string, tweak: SafeAreaTweak, commit = false) {
  if (!activeSafeAreaContribution(plugin, useDesktopExtensions.getState().extensions, usePluginStore.getState().snapshot)) return
  if (commit) updateSavedSafeArea(writeSafeAreaTweak(tweak))
  return applySafeAreaTweak(tweak)
}

export function restoreSafeArea() {
  const snapshot = usePluginStore.getState().snapshot
  const active = useDesktopExtensions.getState().extensions.some(extension => safeAreaContribution(extension, snapshot))
  applySafeAreaTweak(active ? savedSafeAreaTweak() : zeroSafeAreaTweak())
}

const providerStorageKey = 'bilimusic-safe-area-providers'

function readProviders(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(providerStorageKey) ?? '[]')
    if (Array.isArray(stored)) return new Set(stored.filter((id): id is string => typeof id === 'string'))
  } catch {
    // The installed signed manifests can repopulate the list.
  }
  return new Set()
}

export function installSafeAreaPlugins() {
  if (!supportsSafeAreaTweak) return () => undefined
  let active = false
  // Remember verified declarations even if the catalog expires before uninstall.
  const providers = readProviders()
  function sync(removed?: string) {
    const snapshot = usePluginStore.getState().snapshot
    let changed = false
    for (const {manifest} of snapshot?.installed ?? []) {
      if (!manifest?.contributes?.deviceLayout?.safeArea || providers.has(manifest.id)) continue
      providers.add(manifest.id)
      changed = true
    }
    if (removed && providers.delete(removed)) {
      changed = true
      if (!providers.size) {
        clearSafeAreaTweak()
        updateSavedSafeArea(zeroSafeAreaTweak())
      }
    }
    if (changed) {
      try {
        if (providers.size) localStorage.setItem(providerStorageKey, JSON.stringify([...providers]))
        else localStorage.removeItem(providerStorageKey)
      } catch {
        // Keep the provider list in memory when storage is unavailable.
      }
    }
    const next = useDesktopExtensions.getState().extensions.some(extension => safeAreaContribution(extension, snapshot))
    if (active !== next) {
      active = next
      restoreSafeArea()
    }
  }
  const stopRegistry = usePluginStore.subscribe((current, previous) => {
    if (current.snapshot !== previous.snapshot) {
      sync(current.lastUninstalled === previous.lastUninstalled ? undefined : current.lastUninstalled?.id)
    }
  })
  const stopHost = useDesktopExtensions.subscribe((current, previous) => {
    if (current.extensions !== previous.extensions) sync()
  })
  applySafeAreaTweak(zeroSafeAreaTweak())
  sync()
  return () => {
    stopRegistry()
    stopHost()
    applySafeAreaTweak(zeroSafeAreaTweak())
  }
}
