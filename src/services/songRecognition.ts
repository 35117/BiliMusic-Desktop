import {invoke, isTauri} from '@tauri-apps/api/core'
import {create} from 'zustand'
import type {CatalogCandidate} from '../domain/library'
import {assessSongRecognition, decodeSongText, primarySongTitle, readableSongText, songEditSimilarity, songTextIdentity, songTitleIdentity, songVersionConflict, versionSuffix, type SongQuery, type SongQueryInput, type SongRecognitionConfidence} from '../domain/songIdentity'
import {getMusicLexiconStatus, matchArtistCatalogInTitle, registerCachedArtistSongs} from '../domain/musicLexicon'
import {accountEpoch} from './accountScope'
import {recognizeTitleOnServer} from './musicLexicon'

export type RecognitionMode = 'fast' | 'accurate'
const storageKey = 'bilimusic-song-recognition-mode'
export const useSongRecognitionSettings = create<{recognitionMode: RecognitionMode}>(() => {
  try {
    return {recognitionMode: localStorage.getItem(storageKey) === 'fast' ? 'fast' : 'accurate'}
  } catch {
    return {recognitionMode: 'accurate'}
  }
})

export function setRecognitionMode(recognitionMode: RecognitionMode) {
  try {
    localStorage.setItem(storageKey, recognitionMode)
  } catch {
    // Keep the selected mode for this session if storage is unavailable.
  }
  useSongRecognitionSettings.setState({recognitionMode})
}

type CachedSongRecognition = SongQuery & {cacheKey: string; sourceTitle: string; provider: 'bilimusic' | 'netease'; confidence: 'high'; updatedAt: number}
export type ResolveSongInput = SongQueryInput & {durationSeconds?: number; signal?: AbortSignal}
type Resolution = {queries: SongQuery[]; confidence: SongRecognitionConfidence; source: 'local' | 'cache' | 'server' | 'online'}

const memoryCache = new Map<string, CachedSongRecognition>()
let memoryEpoch = -1
function remember(entry: CachedSongRecognition) {
  memoryCache.delete(entry.cacheKey)
  memoryCache.set(entry.cacheKey, entry)
  if (memoryCache.size > 256) {
    const oldest = memoryCache.keys().next()
    if (!oldest.done) memoryCache.delete(oldest.value)
  }
}

function bounded<T>(work: Promise<T>, signal?: AbortSignal, timeout = 1100): Promise<T | undefined> {
  return new Promise(resolve => {
    const finish = (result?: T) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve(result)
    }
    const abort = () => finish()
    const timer = setTimeout(abort, timeout)
    signal?.addEventListener('abort', abort, {once: true})
    if (signal?.aborted) abort()
    void work.then(finish, abort)
  })
}

function strongTitleMatch(wanted: string, actual: string) {
  if (songVersionConflict(wanted, actual)) return false
  if (songTitleIdentity(wanted) === songTitleIdentity(actual)) return true
  const a = primarySongTitle(wanted)
  const b = primarySongTitle(actual)
  return songTextIdentity(a).length >= 5 && songTextIdentity(b).length >= 5 && songEditSimilarity(a, b) >= 0.88
}

function verifiedQuery(candidate: CatalogCandidate | undefined, queries: SongQuery[], duration: number): SongQuery | undefined {
  if (!candidate?.trackName?.trim() || !candidate.artistName?.trim()) return
  const actual = candidate.durationSeconds ?? 0
  if (duration && (!Number.isFinite(actual) || actual <= 0 || Math.abs(duration - actual) > Math.max(20, duration * 0.15))) return
  if (queries.some(query => strongTitleMatch(query.title, candidate.trackName))) return {title: candidate.trackName.trim(), artist: candidate.artistName.trim()}
}

function fetchArtistSongs(artist: string, lexiconVersion: string, expectedSession: string, allowNetwork: boolean) {
  return invoke<{artist: string; songs: string[]} | null>('plugin:song-recognition|music_lexicon_artist_songs', {artist, lexiconVersion, expectedSession, allowNetwork})
}

async function resolveFromArtistCatalog(input: ResolveSongInput, query: SongQuery, artist: string, session: string, online: boolean, valid: () => boolean): Promise<SongQuery | undefined> {
  if (!artist) return
  const {version} = getMusicLexiconStatus()
  const result = await bounded(fetchArtistSongs(artist, version, session, online), input.signal, 5100)
  if (!valid() || !result?.songs.length || getMusicLexiconStatus().version !== version) return
  const match = matchArtistCatalogInTitle(decodeSongText(input.title), artist, result.songs)
  registerCachedArtistSongs(result.artist, result.songs)
  if (!match || (input.artist && query.artist && songTextIdentity(query.artist) !== songTextIdentity(match.artist))) return
  return {title: match.title + versionSuffix(query.title, match.title), artist: result.artist}
}

async function resolveFromProvider(queries: SongQuery[], duration: number, signal?: AbortSignal) {
  const {title, artist} = queries[0]
  const items = await bounded(invoke<CatalogCandidate[]>('metadata_catalog_search', {title, artist, source: 'netease', verification: true}), signal)
  return verifiedQuery(items?.[0], queries, duration)
}

async function resolveFromServer(input: ResolveSongInput, query: SongQuery): Promise<SongQuery | undefined> {
  const response = await bounded(recognizeTitleOnServer(input.title), input.signal, 5100)
  if (!response?.title.trim() || !response.artist.trim() || (response.confidence !== 'high' && response.confidence !== 'medium')) return
  if (input.artist && songTextIdentity(input.artist) !== songTextIdentity(response.artist)) return
  return {title: response.title.trim() + versionSuffix(query.title, response.title), artist: response.artist.trim()}
}

async function verifyStageTwo(input: ResolveSongInput, queries: SongQuery[], artist: string, session: string, duration: number, valid: () => boolean) {
  const online = typeof navigator === 'undefined' || navigator.onLine !== false
  const server = online ? await resolveFromServer(input, queries[0]) : undefined
  if (!valid()) return
  if (server) return {identity: server, provider: 'bilimusic', source: 'server'} as const

  const catalog = await resolveFromArtistCatalog(input, queries[0], artist, session, online, valid)
  if (!valid()) return
  if (catalog) return {identity: catalog, provider: 'bilimusic', source: 'online'} as const

  const provider = online ? await resolveFromProvider(queries, duration, input.signal) : undefined
  if (provider) return {identity: provider, provider: 'netease', source: 'online'} as const
}

export async function resolveSongQueries(input: ResolveSongInput): Promise<Resolution> {
  const {queries, confidence, compilation, detectedArtists} = assessSongRecognition(input)
  const local: Resolution = {queries, confidence, source: 'local'}
  const mode = () => useSongRecognitionSettings.getState().recognitionMode
  if (mode() === 'fast' || confidence === 'high' || compilation || !queries[0]?.title.trim() || input.title.length > 512 || !isTauri()) return local

  const epoch = accountEpoch()
  const valid = () => epoch === accountEpoch() && !input.signal?.aborted && mode() === 'accurate'
  if (!valid()) return local
  if (memoryEpoch !== epoch) {
    memoryCache.clear()
    memoryEpoch = epoch
  }
  const seconds = input.durationSeconds || 0
  const duration = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0
  const cacheKey = JSON.stringify([1, readableSongText(input.title).replace(/\s+/g, ' ').trim(), duration])
  const resolved = (entry: SongQuery, source: 'cache' | 'server' | 'online'): Resolution => ({
    queries: [{title: entry.title, artist: entry.artist}, ...queries.filter(query => songTitleIdentity(query.title) !== songTitleIdentity(entry.title) || songTextIdentity(query.artist) !== songTextIdentity(entry.artist))],
    confidence: 'high',
    source
  })

  const saved = memoryCache.get(cacheKey)
  if (saved) {
    remember(saved)
    return resolved(saved, 'cache')
  }

  // Even offline, a previously verified identity is available from SQLite.
  const session = await bounded(invoke<string>('account_session'), input.signal, 150)
  if (!valid() || typeof session !== 'string' || !session) return local
  const cached = await bounded(invoke<CachedSongRecognition | null>('plugin:song-recognition|recognition_cache_get', {cacheKey, expectedSession: session}), input.signal, 150)
  if (!valid()) return local
  if (cached?.cacheKey === cacheKey && cached.title && cached.artist && cached.confidence === 'high') {
    remember(cached)
    return resolved(cached, 'cache')
  }
  const verified = await verifyStageTwo(input, queries, detectedArtists[0], session, duration, valid)
  if (!verified || !valid()) return local
  const entry: CachedSongRecognition = {...verified.identity, cacheKey, sourceTitle: input.title, provider: verified.provider, confidence: 'high', updatedAt: Date.now()}
  // The native write checks the session again while holding the database lock.
  await bounded(invoke('plugin:song-recognition|recognition_cache_put', {entry, expectedSession: session}), input.signal, 150)
  if (!valid()) return local
  remember(entry)
  return resolved(entry, verified.source)
}
