import {useQuery, useQueryClient} from '@tanstack/react-query'
import {useMemo, useRef} from 'react'
import {accountEpoch} from '../../services/accountScope'
import {collectionVideoRows, listCollectionSnapshots, loadCollectionCatalog, localCollectionTracks} from '../../services/collectionSnapshots'
import type {Collection} from '../../services/collections'
import {listOfflinePlayableTracks} from '../../services/desktopApi'
import {parseSeasonReference} from '../../services/mediaSources'
import {accountKeyAt, accountQueryKey} from '../../services/queryKeys'
import {indexOfflineTracks, useOfflinePlayback} from '../player/offlinePlayback'

export function useCollectionCatalog(item: Collection, active = true, videoRows = false) {
  const client = useQueryClient()
  const {bvid} = item
  const offline = useOfflinePlayback()
  const force = useRef(false)
  const query = useQuery({
    queryKey: accountQueryKey('collection-detail', bvid),
    enabled: active && !offline.offline,
    queryFn: ({signal}) => {
      const refresh = force.current
      force.current = false
      const epoch = accountEpoch()
      return loadCollectionCatalog(bvid, refresh, signal, () => {
        void client.invalidateQueries({queryKey: accountKeyAt(epoch, 'collection-snapshots')})
      })
    }
  })
  const fallback = offline.offline || query.isError
  const cached = useQuery({
    queryKey: accountQueryKey('collection-snapshots', bvid),
    queryFn: () => listCollectionSnapshots(bvid),
    enabled: active && fallback,
    networkMode: 'always',
    retry: false
  })
  // Normal offline playback already loads this index. A provider error can
  // require the same local fallback while the device still has connectivity.
  const local = useQuery({
    queryKey: accountQueryKey('offline-collection-tracks'),
    queryFn: async () => indexOfflineTracks(await listOfflinePlayableTracks()),
    enabled: active && fallback && !offline.library,
    networkMode: 'always',
    refetchOnMount: 'always',
    retry: false
  })
  const library = offline.library ?? local.data
  const snapshot = cached.data?.[0]
  const detail = useMemo(() => {
    if (!fallback) return query.data
    const catalog = snapshot ?? item
    const tracks = localCollectionTracks(bvid, snapshot, library?.byVideo)
    return {
      title: catalog.title,
      coverUrl: catalog.coverUrl,
      uploaderName: catalog.uploaderName,
      tracks: videoRows && parseSeasonReference(bvid) ? collectionVideoRows(tracks) : tracks,
      catalog: undefined,
      season: undefined,
      access: undefined,
      publishedAt: undefined,
      unavailable: 0
    }
  }, [fallback, query.data, snapshot, item, bvid, library, videoRows])
  return {
    detail,
    fresh: fallback ? undefined : query.data,
    fallback,
    offline: fallback ? {offline: true, library: library ?? null} : offline,
    loading: fallback ? cached.isLoading || (!snapshot && !library && local.isLoading) : query.isLoading,
    error: offline.offline ? null : query.error,
    canRefresh: active && !offline.offline && !query.isFetching,
    refresh: () => {
      if (offline.offline || !active) return
      force.current = true
      void query.refetch()
    }
  }
}
