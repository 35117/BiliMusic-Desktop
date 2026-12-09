import {Converter} from 'opencc-js/t2cn'
import seed from './musicLexiconSeed.json'

type MusicLexicon = {
  schemaVersion: number
  version?: string
  artists: string[]
  aliases: Record<string, string>
  hotSongs: Record<string, string>
}

type LexiconSource = 'seed' | 'cached' | 'updated'
export type MusicLexiconStatus = {version: string; source: LexiconSource; artistCount: number; aliasCount: number; hotSongCount: number}
type ArtistSpan = {start: number; end: number; artist: string; length: number}
type Terminal = {artist: string; ascii: boolean}
type TrieNode = {children: Map<string, TrieNode>; terminal?: Terminal}

const simplify = Converter({from: 't', to: 'cn'})
const normalize = (text: string) => simplify(text.normalize('NFKC').toLowerCase())
const compact = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '')
const key = (text: string) => compact(normalize(text))
const asciiWord = /[a-z0-9_]/i
const trieNode = (): TrieNode => ({children: new Map()})

function trimSongPunctuation(normalized: string) {
  let end = normalized.length
  const keep = /[\p{L}\p{N})]/u
  while (end > 0) {
    const last = normalized.charCodeAt(end - 1)
    const width = last >= 0xdc00 && last <= 0xdfff && end > 1 ? 2 : 1
    if (keep.test(normalized.slice(end - width, end))) break
    end -= width
  }
  return normalized.slice(0, end)
}

function hotSongKey(text: string) {
  let core = trimSongPunctuation(normalize(text))
  while (core.endsWith(')')) {
    let depth = 1
    let start = core.length - 1
    while (--start >= 0 && depth) {
      if (core[start] === ')') depth++
      if (core[start] === '(') depth--
      if (!depth) break
    }
    if (depth || start <= 0) break
    core = core.slice(0, start).trimEnd()
  }
  return compact(core)
}

function addArtist(node: TrieNode, spelling: string, artist: string) {
  if (!compact(spelling)) return
  const ascii = [...spelling].every(character => character.charCodeAt(0) <= 0x7f)
  for (let i = 0; i < spelling.length; i++) {
    const letter = spelling[i]
    let next = node.children.get(letter)
    if (!next) {
      next = trieNode()
      node.children.set(letter, next)
    }
    node = next
  }
  node.terminal ??= {artist, ascii}
}

function index(lexicon: MusicLexicon, source: LexiconSource, version: string) {
  const root = trieNode()
  const artists = new Map<string, string>()
  const add = (spelling: string, artist: string) => {
    const normalized = normalize(spelling).trim()
    const compacted = compact(normalized)
    if (compacted && !artists.has(compacted)) artists.set(compacted, artist)
    addArtist(root, normalized, artist)
  }
  for (const artist of lexicon.artists) add(artist, artist)
  for (const [alias, artist] of Object.entries(lexicon.aliases)) add(alias, artist)
  for (const artist of userArtists.values()) add(artist, artist)
  const hotSongs = new Map(Object.entries(lexicon.hotSongs).map(([song, artist]) => [hotSongKey(song), artists.get(key(artist)) || artist]))
  const status: MusicLexiconStatus = {version, source, artistCount: lexicon.artists.length, aliasCount: Object.keys(lexicon.aliases).length, hotSongCount: Object.keys(lexicon.hotSongs).length}
  return {root, artists, hotSongs, status}
}

const userArtists = new Map<string, string>()
let payload: MusicLexicon = seed
let active: ReturnType<typeof index> | undefined

function currentIndex() {
  active ??= index(payload, 'seed', payload.version || '离线种子')
  return active
}

export function loadMusicLexiconPayload(json: string, source: LexiconSource = 'updated', version?: string) {
  const lexicon = JSON.parse(json) as MusicLexicon
  if (lexicon.schemaVersion !== 1) return
  active = index(lexicon, source, version || lexicon.version || '未知')
  payload = lexicon
}

export function registerUserLexiconArtists(artists: string[], replace = false) {
  const changes = new Map(replace ? [] : userArtists)
  for (const value of artists) {
    const credits = value.split(/\b(?:feat|ft|featuring)\.?(?=\s)|[、，]|(?<=\s)[/&](?=\s)/iu)
    for (const name of [value, ...credits]) {
      const artist = name.trim()
      const identity = key(artist)
      if (identity && !/^(?:未知|歌手未知|未知歌手|unknown(?:artist)?)$/iu.test(identity)) changes.set(identity, artist)
    }
  }
  if (changes.size === userArtists.size && [...changes].every(([identity, name]) => userArtists.get(identity) === name)) return
  userArtists.clear()
  for (const [identity, name] of changes) userArtists.set(identity, name)
  if (active) active = index(payload, active.status.source, active.status.version)
}

export const matchLexiconArtist = (text: string) => currentIndex().artists.get(key(text)) || ''

export const getMusicLexiconStatus = () => currentIndex().status

export function lookupHotSongArtist(songTitle: string): string {
  const song = hotSongKey(songTitle)
  return [...song].length >= 3 ? currentIndex().hotSongs.get(song) || '' : ''
}

export function preferArtistBeforeSong(left: string, right: string) {
  const {artists, hotSongs} = currentIndex()
  const l = key(left)
  const r = key(right)
  const leftArtist = artists.get(l)
  const rightArtist = artists.get(r)
  const leftMatch = !!leftArtist && hotSongs.get(r) === leftArtist
  const rightMatch = !!rightArtist && hotSongs.get(l) === rightArtist
  return leftMatch && !rightMatch
}

// Convert normalized offsets to UTF-16 offsets in the input when a compatibility
// character expanded or a combining sequence contracted during normalization.
function sourceOffsets(text: string, normalizedLength: number) {
  if (text.length === normalizedLength && /^[^\p{M}]*$/u.test(text)) return
  const starts: number[] = []
  const ends: number[] = []
  let start = 0
  let offset = 0
  const mark = /\p{M}/u
  const record = (end: number) => {
    for (let i = 0, length = normalize(text.slice(start, end)).length; i < length; i++) {
      starts.push(start)
      ends.push(end)
    }
    start = end
  }
  for (const character of text) {
    if (offset > start && !mark.test(character)) record(offset)
    offset += character.length
  }
  record(offset)
  if (starts.length === normalizedLength) return {starts, ends}
}

function hasWordBoundaries(text: string, start: number, end: number) {
  return !asciiWord.test(text[start - 1] || '') && !asciiWord.test(text[end + 1] || '')
}

function trieMatches(root: TrieNode, normalized: string) {
  const matches: ArtistSpan[][] = []
  for (let start = 0; start < normalized.length; start++) {
    let node = root
    let longest: ArtistSpan | undefined
    for (let end = start; end < normalized.length; end++) {
      const next = node.children.get(normalized[end])
      if (!next) break
      node = next
      const hit = node.terminal
      if (!hit || (hit.ascii && !hasWordBoundaries(normalized, start, end))) continue
      const length = end + 1 - start
      longest = {start, end: end + 1, artist: hit.artist, length}
    }
    if (longest) {
      const sameLength = (matches[longest.length] ??= [])
      sameLength.push(longest)
    }
  }
  return matches
}

/** End is exclusive. Offsets address the original string, length the matched spelling. */
export function findLexiconArtists(text: string): ArtistSpan[] {
  if (!text) return []
  const normalized = normalize(text)
  const matches = trieMatches(currentIndex().root, normalized)
  const occupied = new Uint8Array(normalized.length)
  const byStart: ArtistSpan[] = []
  for (let length = matches.length - 1; length > 0; length--) {
    for (const hit of matches[length] || []) {
      if (occupied.subarray(hit.start, hit.end).includes(1)) continue
      occupied.fill(1, hit.start, hit.end)
      byStart[hit.start] = hit
    }
  }
  const result = byStart.filter(Boolean)
  const offsets = result.length ? sourceOffsets(text, normalized.length) : undefined
  return offsets ? result.map(hit => ({...hit, start: offsets.starts[hit.start], end: offsets.ends[hit.end - 1]})) : result
}
