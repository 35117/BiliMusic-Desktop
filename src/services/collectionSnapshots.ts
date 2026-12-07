import {invoke} from '@tauri-apps/api/core'
import type {Track} from '../domain/track'
import {trackSeasonReference} from '../domain/sourceTitle'
import {accountEpoch} from './accountScope'
import {toTrack} from './collectionTrack'
import {inDesktopShell} from './desktopApi'
import {getSeason, parseSeasonReference, seasonTracks, seasonVideoRow} from './mediaSources'
import {getVideoParts} from './videoPages'

export type CatalogSnapshot = {
  reference: string
  title: string
  coverUrl: string
  uploaderName: string
  tracks: Track[]
}

export async function listCollectionSnapshots(reference?: string): Promise<CatalogSnapshot[]> {
  if (!inDesktopShell) return []
  const epoch = accountEpoch()
  const expectedAccountSession = await invoke<string>('account_session')
  if (epoch !== accountEpoch()) return []
  const snapshots = await invoke<CatalogSnapshot[]>('collection_snapshots', {reference, expectedAccountSession})
  return epoch === accountEpoch() ? snapshots : []
}

export async function loadCollectionCatalog(reference: string, refresh: boolean, signal: AbortSignal, onSnapshot: () => void) {
  const epoch = accountEpoch()
  const current = () => !signal.aborted && epoch === accountEpoch()
  const session = inDesktopShell ? await invoke<string>('account_session').catch(() => undefined) : undefined
  if (!current()) throw new Error('ACCOUNT_SESSION_EXPIRED')
  const season = parseSeasonReference(reference)
  const detail = season ? await loadSeason(season, refresh) : await loadVideo(reference, refresh)
  if (!current()) throw new Error('ACCOUNT_SESSION_EXPIRED')
  if (session && (detail.tracks.length || !detail.unavailable)) {
    const snapshot = collectionSnapshot(reference, detail, detail.catalog ? seasonTracks(detail.catalog) : detail.tracks)
    const saved = await invoke('collection_snapshot_save', {snapshot, complete: !detail.unavailable, expectedAccountSession: session}).then(
      () => true,
      () => false
    )
    if (saved && current()) onSnapshot()
  }
  if (!current()) throw new Error('ACCOUNT_SESSION_EXPIRED')
  return detail
}

async function loadSeason({mid, seasonId}: NonNullable<ReturnType<typeof parseSeasonReference>>, refresh: boolean) {
  const catalog = await getSeason(mid, seasonId, refresh)
  const {title, coverUrl, uploaderName} = catalog.summary
  return {title, coverUrl, uploaderName, tracks: catalog.tracks.map(video => seasonVideoRow(video, catalog.summary)), catalog, access: undefined, publishedAt: undefined, season: undefined, unavailable: catalog.unavailable}
}

async function loadVideo(reference: string, refresh: boolean) {
  const video = await getVideoParts(reference, refresh)
  return {...video, tracks: video.parts.map(part => toTrack(video, part)), catalog: undefined, unavailable: 0}
}

type CatalogMetadata = Pick<CatalogSnapshot, 'title' | 'coverUrl' | 'uploaderName'>

export function collectionSnapshot(reference: string, {title, coverUrl, uploaderName}: CatalogMetadata, tracks: Track[]): CatalogSnapshot {
  return {
    reference,
    title,
    coverUrl,
    uploaderName,
    tracks: tracks.map(({id, source, title, displayTitle, videoTitle, artist, coverUrl, durationSeconds, partCount, resolveParts, publishedAt}) => ({
      id,
      source,
      title,
      displayTitle,
      videoTitle,
      artist: artist || source.uploaderName,
      coverUrl,
      durationSeconds,
      partCount,
      resolveParts,
      publishedAt,
      liked: false
    }))
  }
}

export function localCollectionTracks(reference: string, snapshot: CatalogSnapshot | undefined, localByVideo: ReadonlyMap<string, Track[]> | undefined) {
  if (snapshot) return snapshot.tracks
  if (!localByVideo) return []
  if (!parseSeasonReference(reference)) return localByVideo.get(reference) ?? []
  return Array.from(localByVideo.values())
    .flat()
    .filter(track => trackSeasonReference(track) === reference)
}

export function collectionVideoRows(tracks: Track[]) {
  const rows = new Map<string, Track>()
  for (const track of tracks) {
    const {bvid} = track.source
    if (!rows.has(bvid)) rows.set(bvid, {...track, resolveParts: true})
  }
  return [...rows.values()]
}
