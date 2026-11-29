import {firstSongQuery, type SongQuery} from '../../domain/songIdentity'
import type {Track} from '../../domain/track'
import {accountEpoch} from '../../services/accountScope'

// Keep manual search inputs available across lyric editor mounts in this account session.
const queries = new Map<string, SongQuery>()
let savedEpoch = -1

export function lyricSearchQuery(track: Track, epoch: number): SongQuery {
  const saved = epoch === savedEpoch && epoch === accountEpoch() ? queries.get(track.id) : undefined
  return saved ?? firstSongQuery(track)
}

export function rememberLyricSearchQuery(track: Track, epoch: number, query: SongQuery) {
  if (epoch !== accountEpoch()) return
  if (epoch !== savedEpoch) {
    queries.clear()
    savedEpoch = epoch
  }
  const suggested = firstSongQuery(track)
  if (queries.has(track.id) || query.title !== suggested.title || query.artist !== suggested.artist) queries.set(track.id, query)
}
