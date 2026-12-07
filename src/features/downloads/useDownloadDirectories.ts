import {useQueries, useQuery, useQueryClient} from '@tanstack/react-query'
import {useEffect, useMemo} from 'react'
import type {DownloadRecord} from '../../domain/downloads'
import {collectionDownloadDirectories, playlistDownloadDirectories} from '../../domain/downloadDirectories'
import {listCollectionSnapshots} from '../../services/collectionSnapshots'
import {listCollections} from '../../services/collections'
import {getLinkedFolder, listOfflinePlayableTracks, listPlaylists, listPlaylistTracks} from '../../services/desktopApi'
import {linkedFolderKey} from '../../services/linkedFolders'
import {favoriteVideoTrack} from '../../services/mediaSources'
import {accountQueryKey} from '../../services/queryKeys'
import {indexOfflineTracks} from '../player/offlinePlayback'

export type DownloadMode = 'all' | 'collections' | 'playlists'

export function useDownloadDirectories(records: DownloadRecord[], mode: DownloadMode, active: boolean, searching: boolean, showCatalog: boolean) {
  const client = useQueryClient()
  const groupCollections = active && records.length > 0 && (mode === 'collections' || searching)
  const groupPlaylists = active && records.length > 0 && (mode === 'playlists' || searching)
  const collections = useQuery({queryKey: accountQueryKey('collections'), queryFn: listCollections, enabled: groupCollections, networkMode: 'always'})
  const snapshots = useQuery({queryKey: accountQueryKey('collection-snapshots'), queryFn: () => listCollectionSnapshots(), enabled: groupCollections, networkMode: 'always', retry: false})
  const playlists = useQuery({queryKey: accountQueryKey('playlists'), queryFn: listPlaylists, enabled: groupPlaylists, networkMode: 'always'})
  const lists = (groupPlaylists ? playlists.data : undefined)?.filter(playlist => playlist.trackCount > 0 || playlist.biliFolderId) ?? []
  const membership = useQueries({
    queries: lists.map(playlist => {
      const linked = playlist.biliFolderId
      return linked ? {queryKey: linkedFolderKey(linked), queryFn: () => getLinkedFolder(linked), networkMode: 'always' as const} : {queryKey: accountQueryKey('library', 'saved', playlist.id), queryFn: () => listPlaylistTracks(playlist.id), networkMode: 'always' as const}
    }),
    combine: results => ({
      loading: results.some(result => result.isLoading),
      error: results.find(result => result.isError)?.error,
      lists: results.flatMap((result, index) => {
        const playlist = lists[index]
        const data = result.data
        return data ? [{playlist, tracks: Array.isArray(data) ? data : data.videos.map(favoriteVideoTrack)}] : []
      })
    })
  })
  const local = useQuery({
    queryKey: accountQueryKey('download-local-playable'),
    queryFn: async () => indexOfflineTracks(await listOfflinePlayableTracks()),
    enabled: active && showCatalog,
    networkMode: 'always',
    refetchOnMount: 'always',
    retry: false
  })
  useEffect(() => {
    const update = () => void client.invalidateQueries({queryKey: accountQueryKey('download-local-playable')})
    window.addEventListener('bilimusic-offline-files-changed', update)
    return () => window.removeEventListener('bilimusic-offline-files-changed', update)
  }, [client])
  const collectionGroups = useMemo(() => (groupCollections ? collectionDownloadDirectories(records, collections.data, snapshots.data ?? []) : []), [groupCollections, records, collections.data, snapshots.data])
  const playlistGroups = useMemo(() => (groupPlaylists ? playlistDownloadDirectories(records, membership.lists) : []), [groupPlaylists, records, membership.lists])
  return {
    collectionGroups,
    playlistGroups,
    local: local.data,
    loading: (groupCollections && (collections.isLoading || snapshots.isLoading)) || (groupPlaylists && (playlists.isLoading || membership.loading)),
    error: (groupCollections && (collections.error || snapshots.error)) || (groupPlaylists && (playlists.error || membership.error))
  }
}
