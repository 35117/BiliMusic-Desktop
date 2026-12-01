import {invoke} from '@tauri-apps/api/core'
import {useMemo} from 'react'
import type {ProviderDeclaration} from '../../../packages/plugin-sdk/sdk.mjs'
import {validateLyricsSearchResult} from '../../../packages/plugin-sdk/contract.mjs'
import type {LyricCandidate} from '../../domain/lyrics'
import {useDesktopExtensions} from './host'
import {providesContract} from './workspace'

const contract = 'catalog.lyrics-search'
const version = 1
export type LyricProvider = ProviderDeclaration & {plugin: string; key: string}

export function useLyricProviders() {
  const extensions = useDesktopExtensions(state => state.extensions)
  return useMemo(
    () =>
      extensions.flatMap(({manifest, grants}) => {
        if (!providesContract(grants, contract)) return []
        return (manifest.contributes?.providers ?? []).filter(item => item.contract === contract && item.version === version).map(item => ({...item, plugin: manifest.id, key: `${manifest.id}:${item.id}`}))
      }),
    [extensions]
  )
}

export async function searchPluginLyrics(provider: LyricProvider, title: string, artist: string, durationSeconds?: number): Promise<LyricCandidate[]> {
  const result = await invoke('extension_dispatch', {
    pluginId: provider.plugin,
    kind: 'extension',
    payload: {
      id: provider.id,
      contract,
      version,
      method: 'search',
      input: {title, artist, ...(durationSeconds && {durationMs: Math.max(0, Math.round(durationSeconds * 1000))})}
    }
  })
  return validateLyricsSearchResult(result).map(item => ({
    provider: 'local',
    sourceLabel: provider.title,
    id: item.id,
    trackName: item.title,
    artistName: item.artist,
    albumName: item.album ?? '',
    duration: (item.durationMs ?? 0) / 1000,
    instrumental: false,
    syncedLyrics: item.synced,
    plainLyrics: item.plain,
    translatedLyrics: item.translation,
    romanizedLyrics: item.romanization
  }))
}
