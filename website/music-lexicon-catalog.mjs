import {readFileSync} from 'node:fs'
import {open, readFile, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {gunzip, gzip} from 'node:zlib'

export const catalogDirectory = process.env.MUSIC_LEXICON_DATA_DIR || fileURLToPath(new URL('./data/music-lexicon/', import.meta.url))
const [traditional, simplified] = JSON.parse(readFileSync(new URL('./music-lexicon-characters.json', import.meta.url), 'utf8'))
const characters = new Map([...traditional].map((character, index) => [character, simplified[index]]))
const MAX_ARTIST_BYTES = 128 * 1024
const unzip = promisify(gunzip)

export function foldLexiconText(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Script=Han}/gu, character => characters.get(character) ?? character)
}

export function lexiconKey(text) {
  return foldLexiconText(text).replace(/[^\p{L}\p{N}]/gu, '')
}

function acceptsGzip(header = '') {
  const codings = new Map(
    header.split(',').map(value => {
      const [coding, ...params] = value.toLowerCase().trim().split(';')
      const quality = params.find(parameter => /^\s*q\s*=/.test(parameter))
      return [coding.trim(), quality === undefined ? 1 : Number(quality.split('=')[1])]
    })
  )
  return (codings.get('gzip') ?? codings.get('*') ?? 0) > 0
}

export function lexiconJson(res, status, body, headers = {}) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers})
  res.end(JSON.stringify(body))
}

function validVersion(version) {
  if (typeof version !== 'string') return false
  const date = version.slice(0, 10)
  const build = version.slice(10)
  return /^\d{4}\.\d{2}\.\d{2}$/.test(date) && (!build || /^\.\d+$/.test(build))
}

export async function readCatalogRange(file, range, dataSize) {
  const [offset, length] = range
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > MAX_ARTIST_BYTES || offset + length > dataSize) {
    throw new Error('Invalid artist song catalog range')
  }
  const buffer = Buffer.allocUnsafe(length)
  let read = 0
  while (read < length) {
    const {bytesRead} = await file.read(buffer, read, length - read, offset + read)
    if (!bytesRead) throw new Error('Incomplete artist song catalog range')
    read += bytesRead
  }
  return buffer
}

export function decompressCatalogRecord(bytes) {
  return unzip(bytes, {maxOutputLength: MAX_ARTIST_BYTES})
}

export function createStaticCatalog(directory = catalogDirectory) {
  const indexPath = join(directory, 'artist-songs.idx.json')
  const dataPath = join(directory, 'artist-songs.dat')
  let index
  let stamp

  async function loadIndex() {
    const info = await stat(indexPath)
    const current = `${info.ino}:${info.mtimeMs}:${info.size}`
    if (current === stamp) return index
    const next = JSON.parse(await readFile(indexPath, 'utf8'))
    if (next.schemaVersion !== 1 || !validVersion(next.version) || !next.entries || !next.aliases) {
      throw new Error('Invalid artist song catalog index')
    }
    const lastRange = Object.values(next.entries).at(-1)
    const dataSize = lastRange ? lastRange[0] + lastRange[1] : 0
    index = {...next, dataSize}
    stamp = current
    return index
  }

  async function readRecord(catalog, canonical) {
    const file = await open(dataPath, 'r')
    try {
      if ((await file.stat()).size !== catalog.dataSize) throw new Error('Artist song catalog changed during lookup')
      return await readCatalogRange(file, catalog.entries[canonical], catalog.dataSize)
    } finally {
      await file.close()
    }
  }

  return {loadIndex, readRecord}
}

export function resolveCatalogArtist(catalog, norm) {
  if (Object.hasOwn(catalog.entries, norm)) return norm
  if (Object.hasOwn(catalog.aliases, norm)) return catalog.aliases[norm]
}

export function createLexiconRateLimiter(requestsPerMinute) {
  const requests = new Map()
  let minute
  return address => {
    const now = Math.floor(Date.now() / 60_000)
    if (now !== minute) {
      minute = now
      requests.clear()
    }
    const count = requests.get(address) ?? 0
    if (count >= requestsPerMinute || (!count && requests.size >= 10_000)) return false
    requests.set(address, count + 1)
    return true
  }
}

const zip = promisify(gzip)

async function locateArtistSongs(catalog, lookup, normalized) {
  const record = await lookup?.(normalized)
  if (record) {
    const {version, norm, artist, songs} = record
    return {
      version,
      norm,
      read: gzip => {
        const bytes = Buffer.from(JSON.stringify({version, artist, songs}))
        return gzip ? zip(bytes) : bytes
      }
    }
  }
  const index = await catalog.loadIndex()
  const norm = resolveCatalogArtist(index, normalized)
  if (!norm) return
  return {
    version: index.version,
    norm,
    read: async gzip => {
      const bytes = await catalog.readRecord(index, norm)
      return gzip ? bytes : decompressCatalogRecord(bytes)
    }
  }
}

export function createArtistSongsHandler({directory, catalog = createStaticCatalog(directory), lookup, clientAddress = req => req.socket.remoteAddress, requestsPerMinute = 60} = {}) {
  const admitRequest = createLexiconRateLimiter(requestsPerMinute)
  const json = (res, status, error, headers) => lexiconJson(res, status, {error}, headers)

  return async function handleArtistSongs(req, res, url) {
    if (req.method !== 'GET') return json(res, 405, '不支持此操作。', {Allow: 'GET'})
    if (!admitRequest(clientAddress(req))) return json(res, 429, '请求过多，请稍后重试。', {'Retry-After': '60'})
    const artists = url.searchParams.getAll('artist')
    const raw = artists[0] ?? ''
    const artist = raw.trim()
    const normalized = lexiconKey(artist)
    if (artists.length !== 1 || !normalized || [...raw].length > 64 || /\p{Cc}/u.test(raw)) {
      return json(res, 400, '无效的歌手名称')
    }
    let record
    try {
      record = await locateArtistSongs(catalog, lookup, normalized)
    } catch (error) {
      if (error.code === 'ENOENT') return json(res, 503, '歌手曲目暂不可用')
      throw error
    }
    if (!record) return json(res, 404, '未找到该歌手曲目')

    const etag = `"${record.version}:${encodeURIComponent(record.norm)}"`
    const headers = {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=86400', ETag: etag, Vary: 'Accept-Encoding'}
    const gzip = acceptsGzip(req.headers['accept-encoding'])
    if (gzip) headers['Content-Encoding'] = 'gzip'
    if (req.headers['if-none-match']?.split(',').some(tag => [etag, '*'].includes(tag.trim().replace(/^W\//, '')))) {
      res.writeHead(304, headers)
      return res.end()
    }

    const body = await record.read(gzip)
    res.writeHead(200, {...headers, 'Content-Length': body.length})
    res.end(body)
  }
}
