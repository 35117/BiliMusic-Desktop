import {readFileSync} from 'node:fs'
import {open, readFile, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {gunzip} from 'node:zlib'

const CATALOG_PATH = fileURLToPath(new URL('./data/music-lexicon/', import.meta.url))
const [traditional, simplified] = JSON.parse(readFileSync(new URL('./music-lexicon-characters.json', import.meta.url), 'utf8'))
const characters = new Map([...traditional].map((character, index) => [character, simplified[index]]))
const MAX_ARTIST_BYTES = 128 * 1024
const unzip = promisify(gunzip)

function normalizeArtist(artist) {
  return artist
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/\p{Script=Han}/gu, character => characters.get(character) ?? character)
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

function json(res, status, error, headers = {}) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers})
  res.end(JSON.stringify({error}))
}

function validVersion(version) {
  if (typeof version !== 'string') return false
  const date = version.slice(0, 10)
  const build = version.slice(10)
  return /^\d{4}\.\d{2}\.\d{2}$/.test(date) && (!build || /^\.\d+$/.test(build))
}

async function readRange(dataPath, range, dataSize) {
  const [offset, length] = range
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > MAX_ARTIST_BYTES || offset + length > dataSize) {
    throw new Error('Invalid artist song catalog range')
  }
  const buffer = Buffer.allocUnsafe(length)
  const file = await open(dataPath, 'r')
  try {
    if ((await file.stat()).size !== dataSize) throw new Error('Artist song catalog changed during lookup')
    let read = 0
    while (read < length) {
      const {bytesRead} = await file.read(buffer, read, length - read, offset + read)
      if (!bytesRead) throw new Error('Incomplete artist song catalog range')
      read += bytesRead
    }
  } finally {
    await file.close()
  }
  return buffer
}

export function createArtistSongsHandler({directory = process.env.MUSIC_LEXICON_DATA_DIR || CATALOG_PATH, clientAddress = req => req.socket.remoteAddress, requestsPerMinute = 60} = {}) {
  const indexPath = join(directory, 'artist-songs.idx.json')
  const dataPath = join(directory, 'artist-songs.dat')
  const requests = new Map()
  let minute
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

  function admitRequest(address) {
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

  return async function handleArtistSongs(req, res, url) {
    if (req.method !== 'GET') return json(res, 405, '不支持此操作。', {Allow: 'GET'})
    if (!admitRequest(clientAddress(req))) return json(res, 429, '请求过多，请稍后重试。', {'Retry-After': '60'})
    const artists = url.searchParams.getAll('artist')
    const raw = artists[0] ?? ''
    const artist = raw.trim()
    const normalized = normalizeArtist(artist)
    if (artists.length !== 1 || !normalized || [...raw].length > 64 || /\p{Cc}/u.test(raw)) {
      return json(res, 400, '无效的歌手名称')
    }
    let catalog
    try {
      catalog = await loadIndex()
    } catch (error) {
      if (error.code === 'ENOENT') return json(res, 503, '歌手曲目暂不可用')
      throw error
    }
    const canonical = Object.hasOwn(catalog.aliases, normalized) ? catalog.aliases[normalized] : normalized
    const range = Object.hasOwn(catalog.entries, canonical) ? catalog.entries[canonical] : undefined
    if (!range) return json(res, 404, '未找到该歌手曲目')

    const etag = `"${catalog.version}:${encodeURIComponent(canonical)}"`
    const headers = {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=86400', ETag: etag, Vary: 'Accept-Encoding'}
    const gzip = acceptsGzip(req.headers['accept-encoding'])
    if (gzip) headers['Content-Encoding'] = 'gzip'
    if (req.headers['if-none-match']?.split(',').some(tag => [etag, '*'].includes(tag.trim().replace(/^W\//, '')))) {
      res.writeHead(304, headers)
      return res.end()
    }

    const buffer = await readRange(dataPath, range, catalog.dataSize)
    const body = gzip ? buffer : await unzip(buffer, {maxOutputLength: MAX_ARTIST_BYTES})
    res.writeHead(200, {...headers, 'Content-Length': body.length})
    res.end(body)
  }
}
