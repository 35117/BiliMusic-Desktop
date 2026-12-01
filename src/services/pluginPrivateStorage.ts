export type LegacyPluginRow = {value: unknown; revision: string}
export type LegacyPluginRows = Record<string, LegacyPluginRow>

const prefix = (plugin: string) => 'bilimusic-plugin-storage:' + plugin + ':'

function legacyKey(plugin: string, partition: string) {
  return prefix(plugin) + partition.replace(/^connection:/, '')
}

export function legacyPluginRows(plugin: string, partition: string): LegacyPluginRows | undefined {
  try {
    const text = localStorage.getItem(legacyKey(plugin, partition))
    if (!text) return
    const rows: unknown = JSON.parse(text)
    if (!rows || typeof rows !== 'object' || Array.isArray(rows)) return
    if (!Object.values(rows).every((row: unknown) => row !== null && typeof row === 'object' && Object.hasOwn(row, 'value') && 'revision' in row && typeof row.revision === 'string')) return
    return rows as LegacyPluginRows
  } catch {
    return undefined
  }
}

export function legacyPluginStorage(plugin: string): Record<string, LegacyPluginRows> {
  const own = prefix(plugin)
  const entries: [string, LegacyPluginRows][] = []
  for (let index = 0; index < localStorage.length; index++) {
    const name = localStorage.key(index)
    if (!name?.startsWith(own)) continue
    const remainder = name.slice(own.length)
    const partition = remainder === 'device' || remainder.startsWith('account:') ? remainder : 'connection:' + remainder
    const rows = legacyPluginRows(plugin, partition)
    if (rows) entries.push([partition, rows])
  }
  return Object.fromEntries(entries)
}

export function clearLegacyPluginStorage(plugin: string) {
  const own = prefix(plugin)
  for (let index = localStorage.length - 1; index >= 0; index--) {
    const key = localStorage.key(index)
    if (key?.startsWith(own)) localStorage.removeItem(key)
  }
  localStorage.removeItem('bilimusic.plugin.settings:' + plugin)
  localStorage.removeItem('bilimusic.plugin.tasks:' + plugin)
}
