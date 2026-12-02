import {createHash} from 'node:crypto'
import {readFile, realpath, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {HttpError} from './validation.mjs'

const MAX_RECEIPTS = 20
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const pluginSegment = '[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?'
const PLUGIN_ID = new RegExp(`^${pluginSegment}\\.${pluginSegment}$`)
const versionPart = '(?:0|[1-9][0-9]{0,8})'
const VERSION = new RegExp(`^${versionPart}\\.${versionPart}\\.${versionPart}$`)
const CATALOG_LIMIT = 2 * 1024 * 1024

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value
}

function fields(value, required) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === required.length && required.every(key => Object.hasOwn(value, key))
}

export function validateDownloadReceipts(input) {
  const error = new HttpError(400, '插件下载回执格式不正确。')
  if (!fields(input, ['receipts']) || !Array.isArray(input.receipts) || !input.receipts.length || input.receipts.length > MAX_RECEIPTS) throw error
  const receipts = new Map()
  for (const receipt of input.receipts) {
    if (!fields(receipt, ['id', 'version', 'receiptId']) || !matches(receipt.id, PLUGIN_ID) || !matches(receipt.version, VERSION) || !matches(receipt.receiptId, UUID_V4)) throw error
    const existing = receipts.get(receipt.receiptId)
    if (existing && (existing.id !== receipt.id || existing.version !== receipt.version)) throw error
    receipts.set(receipt.receiptId, receipt)
  }
  return [...receipts.values()]
}

export function validateRating(input) {
  if (!fields(input, ['id', 'score', 'key']) || !matches(input.id, PLUGIN_ID) || !matches(input.key, UUID_V4) || !Number.isInteger(input.score) || input.score < 1 || input.score > 5) {
    throw new HttpError(400, '插件评分格式不正确。')
  }
  return input
}

export async function readPluginStatsRequest(req) {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, '请提交 JSON 格式。')
  const limit = 4096
  const error = new HttpError(413, '插件统计请求过大。')
  if (Number(req.headers['content-length']) > limit) throw error
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    size += chunk.length
    if (size > limit) throw error
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    throw new HttpError(400, '插件统计请求格式不正确。')
  }
}

export function createPluginWriteLimiter(now = Date.now) {
  const addresses = new Map()
  let minute = -1
  let total = 0
  return (address, mode, cost = 1) => {
    const time = now()
    const currentMinute = Math.floor(time / 60_000)
    if (minute !== currentMinute) {
      minute = currentMinute
      addresses.clear()
      total = 0
    }
    const key = `${mode}:${address}`
    const used = addresses.get(key) ?? 0
    const limit = mode === 'download' ? 60 : 12
    if (used + cost > limit || total + cost > 3_000) {
      const error = new HttpError(429, '操作过于频繁，请稍后重试。')
      error.retryAfter = Math.ceil(((minute + 1) * 60_000 - time) / 1000)
      throw error
    }
    addresses.set(key, used + cost)
    total += cost
  }
}

// The registry verifier populates the read-only publication mount. Resolve the
// active link once per request and read release identities from the envelope.
export function createPublishedPluginLookup(directory) {
  let previous
  return async () => {
    try {
      const active = await realpath(directory)
      async function metadata(version, suffix) {
        const indexPath = join(active, `index${suffix}.json`)
        const catalogPath = join(active, `catalog${suffix}.json`)
        const index = await stat(indexPath).catch(error => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
        if (!index) return undefined
        const files = [index, await stat(catalogPath)]
        if (files.some(file => !file.isFile() || file.size > CATALOG_LIMIT)) throw new Error('Invalid registry files')
        return {version, indexPath, catalogPath, files}
      }
      const [executable, desktop, current] = await Promise.all([metadata(4, '-v4'), metadata(3, '-v3'), metadata(2, '-v2')])
      const publications = [executable, desktop, current ?? (await metadata(1, ''))].filter(Boolean)
      if (!publications.length) throw new Error('Missing plugin index')
      const stamp = [active, ...publications.flatMap(({version, files}) => [version, ...files.flatMap(file => [file.dev, file.ino, file.size, file.mtimeMs])])].join('\n')
      if (previous?.stamp === stamp) return previous.releases
      const releases = new Map()
      for (const {version, indexPath, catalogPath} of publications) {
        const envelopeBytes = await readFile(catalogPath)
        if (envelopeBytes.length > CATALOG_LIMIT) throw new Error('Oversized registry files')
        const envelope = JSON.parse(envelopeBytes)
        if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') throw new Error('Invalid signed publication')
        const signature = Buffer.from(envelope.signature, 'base64')
        if (signature.length !== 64 || signature.toString('base64') !== envelope.signature) throw new Error('Invalid publication signature')
        const payloadBytes = Buffer.from(envelope.payload, 'base64')
        if (payloadBytes.length > CATALOG_LIMIT) throw new Error('Oversized publication payload')
        if (version < 4) {
          const indexBytes = await readFile(indexPath)
          if (indexBytes.length > CATALOG_LIMIT || !indexBytes.equals(payloadBytes)) throw new Error('Index does not match the signed publication')
        }
        const index = JSON.parse(payloadBytes)
        if (index.schemaVersion !== version || !Array.isArray(index.plugins) || index.plugins.length > 2_000) throw new Error('Invalid plugin index')
        for (const item of index.plugins) {
          const plugin = version === 2 ? item.entry : item
          if (!matches(plugin.id, PLUGIN_ID) || !Array.isArray(plugin.releases) || plugin.releases.length > 100) throw new Error('Invalid plugin entry')
          const versions = releases.get(plugin.id) ?? new Set()
          for (const release of plugin.releases) {
            if (!matches(release.version, VERSION)) throw new Error('Invalid plugin version')
            versions.add(release.version)
          }
          releases.set(plugin.id, versions)
        }
      }
      previous = {stamp, releases}
      return releases
    } catch {
      throw new HttpError(503, '插件统计暂不可用，请稍后重试。')
    }
  }
}

export async function initializePluginStats(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS plugin_download_counts (
    plugin_id text PRIMARY KEY,
    downloads bigint NOT NULL CHECK(downloads >= 0));
    CREATE TABLE IF NOT EXISTS plugin_download_receipts (
      receipt_id uuid PRIMARY KEY, plugin_id text NOT NULL, version text NOT NULL);
    CREATE TABLE IF NOT EXISTS plugin_ratings (
      plugin_id text NOT NULL, key_hash bytea NOT NULL, score smallint NOT NULL CHECK(score BETWEEN 1 AND 5),
      PRIMARY KEY(plugin_id, key_hash));`)
}

export async function recordPluginDownloads(db, receipts, published) {
  const recognized = receipts.filter(receipt => published.get(receipt.id)?.has(receipt.version))
  if (!recognized.length) return []
  const values = [recognized.map(receipt => receipt.receiptId), recognized.map(receipt => receipt.id), recognized.map(receipt => receipt.version)]
  await db.query(
    `WITH added AS (
      INSERT INTO plugin_download_receipts(receipt_id,plugin_id,version)
      SELECT receipt_id, plugin_id, version FROM unnest($1::uuid[], $2::text[], $3::text[]) AS receipt(receipt_id,plugin_id,version)
      ORDER BY receipt_id ON CONFLICT(receipt_id) DO NOTHING RETURNING plugin_id
    ) INSERT INTO plugin_download_counts(plugin_id,downloads)
      SELECT plugin_id, count(*) FROM added GROUP BY plugin_id ORDER BY plugin_id
      ON CONFLICT(plugin_id) DO UPDATE SET downloads=plugin_download_counts.downloads+EXCLUDED.downloads`,
    values
  )
  // A concurrent ON CONFLICT hit may be invisible to the inserting statement's
  // snapshot. Read committed identities in a separate query to acknowledge it.
  const result = await db.query(
    `SELECT receipt_id FROM unnest($1::uuid[], $2::text[], $3::text[]) AS receipt(receipt_id,plugin_id,version)
      JOIN plugin_download_receipts USING(receipt_id,plugin_id,version)`,
    values
  )
  return result.rows.map(row => row.receipt_id)
}

function countValue(text) {
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid plugin count')
  return value
}

function ratingValue(row) {
  const average = Number(row.average)
  const count = countValue(row.count)
  if (!Number.isFinite(average) || average < 0 || average > 5 || (count > 0 && average < 1)) throw new Error('Invalid plugin rating')
  return {average, count}
}

export async function savePluginRating(db, {id, score, key}) {
  const hash = createHash('sha256').update(key).digest()
  await db.query(
    `INSERT INTO plugin_ratings(plugin_id,key_hash,score) VALUES($1,$2,$3)
      ON CONFLICT(plugin_id,key_hash) DO UPDATE SET score=EXCLUDED.score WHERE plugin_ratings.score<>EXCLUDED.score`,
    [id, hash, score]
  )
  const result = await db.query('SELECT AVG(score)::float8 AS average, count(*)::text AS count FROM plugin_ratings WHERE plugin_id=$1', [id])
  return ratingValue(result.rows[0])
}

export async function getPluginStats(db) {
  const [downloads, ratings] = await Promise.all([db.query('SELECT plugin_id, downloads::text AS downloads FROM plugin_download_counts'), db.query('SELECT plugin_id, AVG(score)::float8 AS average, count(*)::text AS count FROM plugin_ratings GROUP BY plugin_id')])
  return {
    counts: Object.fromEntries(downloads.rows.map(row => [row.plugin_id, countValue(row.downloads)])),
    ratings: Object.fromEntries(ratings.rows.map(row => [row.plugin_id, ratingValue(row)])),
    available: true
  }
}
