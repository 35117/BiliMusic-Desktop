import {invoke, isTauri} from '@tauri-apps/api/core'
import {create} from 'zustand'
import {compareVersions} from '../shared/version'

export type PluginPlatform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'car' | 'harmony'
export type PluginCategory = 'hot-search' | 'recommendation' | 'theme'
export type PluginPermission = 'recommendation-account'
export type PluginAuthor = {id: string; name: string; description: string; homepage?: string}
export type PluginRelease = {version: string; minAppVersion: string; platforms: PluginPlatform[]; permissions: PluginPermission[]; changelog: string[]; size: number}
export type PluginEntry = {id: string; name: string; description: string; author: string; category: PluginCategory; keywords: string[]; icon?: string; screenshots: string[]; releases: PluginRelease[]}
export type PluginContribution = {kind: 'rankedList'; provider: 'bilibili' | 'qq' | 'netease'} | {kind: 'recommendation'; provider: 'bilibili' | 'netease'} | {kind: 'theme'; tokens: {accent: string}}

export type InstalledPlugin = {
  entry: PluginEntry
  package: {id: string; version: string; contribution: PluginContribution}
  enabled: boolean
  revoked: boolean
  compatible: boolean
  trusted: boolean
}

type Catalog = {expiresAt: number; authors: PluginAuthor[]; plugins: PluginEntry[]; revoked: {id: string; version: string}[]}
type MarketStatus = 'online' | 'cached' | 'expired' | 'unavailable' | 'unconfigured'
export type PluginSnapshot = {catalog: Catalog | null; status: MarketStatus; installed: InstalledPlugin[]; platform: PluginPlatform; appVersion: string}
export type PluginRating = {average: number; count: number}
export type PluginStats = {counts: Record<string, number>; ratings: Record<string, PluginRating>; available: boolean; myRatings: Record<string, number>}

const officialPlugins = {
  daily: 'bilimusic.daily',
  feed: 'bilimusic.feed',
  bili: 'bilimusic.bili',
  qq: 'bilimusic.qq',
  netease: 'bilimusic.netease'
} as const

export function officialPluginId(id: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(officialPlugins, id) ? officialPlugins[id as keyof typeof officialPlugins] : undefined
}

export function enabledPluginSearchIds(installed: InstalledPlugin[], legacy: string[]): string[] {
  return Object.entries(officialPlugins).flatMap(([id, pluginId]) => {
    const existing = installed.find(plugin => plugin.package.id === pluginId)
    if (existing) return isPluginActive(existing) && existing.package.contribution.kind !== 'theme' ? [id] : []
    return legacy.includes(id) ? [id] : []
  })
}

export function isPluginActive(plugin: InstalledPlugin | undefined): boolean {
  return Boolean(plugin?.enabled && plugin.compatible && plugin.trusted && !plugin.revoked)
}

export function matchingPlugins(catalog: Catalog | null | undefined, query: string, filter: PluginCategory | 'all') {
  const normalized = query.trim().toLowerCase()
  const words = normalized.split(/\s+/).filter(Boolean)
  const compact = normalized.replace(/\s+/g, '')
  return (catalog?.plugins ?? []).filter(entry => {
    if (filter !== 'all' && entry.category !== filter) return false
    const author = catalog?.authors.find(author => author.id === entry.author)
    const fields = [entry.id, entry.name, entry.description, entry.author, author?.name ?? '', ...entry.keywords].map(value => value.toLowerCase())
    const text = fields.join(' ')
    return words.every(word => text.includes(word)) || fields.some(field => field.replace(/\s+/g, '').includes(compact))
  })
}

export function pluginReleases(snapshot: PluginSnapshot, entry: PluginEntry, installed?: InstalledPlugin) {
  const released = entry.releases.filter(release => !snapshot.catalog?.revoked.some(revocation => revocation.id === entry.id && revocation.version === release.version))
  const latest = released.reduce<PluginRelease | undefined>((best, release) => (!best || compareVersions(release.version, best.version) > 0 ? release : best), undefined)
  const compatible = released.filter(release => release.platforms.includes(snapshot.platform) && compareVersions(release.minAppVersion, snapshot.appVersion) <= 0)
  const installable = compatible.reduce<PluginRelease | undefined>((best, release) => (!best || compareVersions(release.version, best.version) > 0 ? release : best), undefined)
  if (!installable || !installed || installed.revoked) return {latest, installable}
  const comparison = compareVersions(installable.version, installed.package.version)
  const available = comparison > 0 || (comparison === 0 && !installed.trusted)
  return {latest, installable: available ? installable : undefined}
}

export function themeAccentPair(accent: string) {
  if (!/^#[0-9a-f]{6}$/i.test(accent)) return undefined
  const channels = [1, 3, 5].map(offset => Number.parseInt(accent.slice(offset, offset + 2), 16))
  const mix = (toward: number, accepts: (luminance: number) => boolean) => {
    for (let step = 0; step <= 20; step++) {
      const values = channels.map(channel => Math.round(channel + ((toward - channel) * step) / 20))
      const linear = values.map(value => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4))
      if (accepts(0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2])) return `rgb(${values.join(', ')})`
    }
    return accent
  }
  return {light: mix(0, luminance => luminance <= 0.14), dark: mix(255, luminance => luminance >= 0.42)}
}

function applyPluginTheme(installed: InstalledPlugin[]) {
  if (typeof document === 'undefined') return
  const active = installed.find(plugin => isPluginActive(plugin) && plugin.package.contribution.kind === 'theme')
  const contribution = active?.package.contribution
  const pair = contribution?.kind === 'theme' ? themeAccentPair(contribution.tokens.accent) : undefined
  const style = document.documentElement.style
  if (pair) {
    style.setProperty('--plugin-accent-light', pair.light)
    style.setProperty('--plugin-accent-dark', pair.dark)
  } else {
    style.removeProperty('--plugin-accent-light')
    style.removeProperty('--plugin-accent-dark')
  }
}

const absent: PluginSnapshot = {catalog: null, status: 'unavailable', installed: [], platform: 'linux', appVersion: '0.0.0'}
type PluginState = {
  snapshot?: PluginSnapshot
  stats?: PluginStats
  busy?: string
  error?: string
  refresh: () => Promise<boolean>
  install: (id: string, version: string) => Promise<boolean>
  setEnabled: (id: string, enabled: boolean) => Promise<boolean>
  uninstall: (id: string) => Promise<boolean>
  rate: (id: string, score: number) => Promise<void>
}

let initialRead: Promise<boolean> | undefined
const native = isTauri()
const refreshInterval = 30 * 60_000
let lastRefresh = 0
let statsRequest: Promise<void> | undefined
let ratingRevision = 0

function updateStats() {
  if (!native) return Promise.resolve()
  if (statsRequest) return statsRequest
  const revision = ratingRevision
  statsRequest = invoke<PluginStats>('plugin_market_stats')
    .then(stats => {
      if (revision === ratingRevision) usePluginStore.setState({stats})
    })
    .catch(() => undefined)
    .finally(() => {
      statsRequest = undefined
    })
  return statsRequest
}

async function run(command: string, busy: string, args?: Record<string, unknown>): Promise<boolean> {
  if (usePluginStore.getState().busy) return false
  if (command === 'plugin_market_refresh') lastRefresh = Date.now()
  usePluginStore.setState({busy, error: undefined})
  try {
    const result = native ? await invoke<PluginSnapshot>(command, args) : absent
    const previous = usePluginStore.getState().snapshot
    if (command !== 'plugin_market_refresh' && previous?.status === 'online' && result.status === 'cached') {
      result.status = 'online'
    }
    applyPluginTheme(result.installed)
    usePluginStore.setState({snapshot: result})
    return true
  } catch (error) {
    const message = typeof error === 'object' && error && 'message' in error && typeof error.message === 'string' ? error.message : '插件操作失败，请重试'
    usePluginStore.setState({error: message})
    return false
  } finally {
    usePluginStore.setState({busy: undefined})
  }
}

export function initPluginRegistry() {
  initialRead ??= run('plugin_snapshot', 'initial')
  return initialRead
}

export function installPluginMaintenance() {
  if (!native) return () => undefined
  let stopped = false
  const refreshInstalled = () => {
    if (stopped || document.visibilityState !== 'visible' || Date.now() - lastRefresh < refreshInterval) return
    const {snapshot, busy} = usePluginStore.getState()
    if (!busy && snapshot?.status !== 'unconfigured' && snapshot?.installed.length) {
      void run('plugin_market_refresh', 'refresh')
      void updateStats()
    }
  }
  void initPluginRegistry().then(refreshInstalled)
  const timer = window.setInterval(refreshInstalled, refreshInterval)
  document.addEventListener('visibilitychange', refreshInstalled)
  return () => {
    stopped = true
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', refreshInstalled)
  }
}

export const usePluginStore = create<PluginState>(() => ({
  async refresh() {
    await initPluginRegistry()
    void updateStats()
    return run('plugin_market_refresh', 'refresh')
  },
  async install(id, version) {
    const installed = await run('plugin_install', id, {id, version})
    if (installed) void Promise.resolve(statsRequest).then(updateStats)
    return installed
  },
  setEnabled: (id, enabled) => run('plugin_set_enabled', id, {id, enabled}),
  uninstall: id => run('plugin_uninstall', id, {id}),
  async rate(id, score) {
    if (!native || usePluginStore.getState().busy) return
    usePluginStore.setState({busy: `rate:${id}`, error: undefined})
    try {
      const rating = await invoke<PluginRating & {score: number}>('plugin_rate', {id, score})
      ratingRevision++
      const stats = usePluginStore.getState().stats
      usePluginStore.setState({
        stats: {available: stats?.available ?? false, counts: stats?.counts ?? {}, ratings: {...stats?.ratings, [id]: rating}, myRatings: {...stats?.myRatings, [id]: rating.score}}
      })
      void Promise.resolve(statsRequest).then(updateStats)
    } catch (error) {
      const message = typeof error === 'object' && error && 'message' in error && typeof error.message === 'string' ? error.message : '评分提交失败，请重试'
      usePluginStore.setState({error: message})
    } finally {
      usePluginStore.setState({busy: undefined})
    }
  }
}))
