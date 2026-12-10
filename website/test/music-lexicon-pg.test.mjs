import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp, rename, rm, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {gzipSync} from 'node:zlib'
import pg from 'pg'
import {lexiconKey} from '../music-lexicon-catalog.mjs'
import {createLexiconBackend, syncLexiconCatalogToPg} from '../music-lexicon-pg.mjs'

const version = '2026.12.10.1'
const nextVersion = '2026.12.10.2'
const artists = {
  周杰伦: ['晴天', '共同歌名', '深海回音', '喜欢', '说好不哭', '遥远的星际线', '海边剧场', '光亮'],
  周深: ['深海回音', '共同歌名', '光亮'],
  深空乐团: ['Northern Lights Anthem', '星际航行日志'],
  Aimer: ['残響散歌']
}

async function writeCatalog(directory, catalogVersion, records = artists) {
  const chunks = []
  const entries = {}
  let offset = 0
  let songCount = 0
  for (const [artist, songs] of Object.entries(records)) {
    const bytes = gzipSync(JSON.stringify({version: catalogVersion, artist, songs}))
    entries[lexiconKey(artist)] = [offset, bytes.length]
    chunks.push(bytes)
    offset += bytes.length
    songCount += songs.length
  }
  const aliases = {jaychou: '周杰伦', 周董: '周杰伦'}
  const index = {schemaVersion: 1, version: catalogVersion, entries, aliases, artistCount: chunks.length, songCount}
  for (const [file, bytes] of [
    ['artist-songs.dat', Buffer.concat(chunks)],
    ['artist-songs.idx.json', JSON.stringify(index)]
  ]) {
    await writeFile(join(directory, file + '.tmp'), bytes)
    await rename(join(directory, file + '.tmp'), join(directory, file))
  }
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'bilimusic-lexicon-pg-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeCatalog(directory, version)
  return directory
}

async function routes(t, backend) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    try {
      if (url.pathname.endsWith('/recognize')) await backend.handleRecognize(req, res)
      else await backend.handleArtistSongs(req, res, url)
    } catch (error) {
      res.writeHead(500)
      res.end(error.message)
    }
  }).listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => server.close(resolve)))
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/api/v1/lexicon/`
  const json = (body, options = {}) => fetch(base + 'recognize', {method: 'POST', headers: {'Content-Type': 'application/json'}, body, ...options})
  const recognize = async title => {
    const response = await json(JSON.stringify({title}))
    assert.equal(response.status, 200)
    return response.json()
  }
  const songs = (artist, headers) => fetch(base + 'artist-songs?artist=' + encodeURIComponent(artist), {headers})
  return {url: base + 'recognize', json, recognize, songs}
}

const match = (title, artist, confidence, via, catalogVersion = version) => ({version: catalogVersion, match: {title, artist, confidence}, via})
const miss = (via = 'none') => ({version, match: null, via})

test('static recognition collapses aliased artist songs and excludes traps and work quotes', async t => {
  const directory = await fixture(t)
  const api = await routes(t, createLexiconBackend({directory}))
  assert.deepEqual(await api.recognize('試聽 Ｊａｙ Ｃｈｏｕ「晴天」'), match('晴天', '周杰伦', 'high', 'static-artist-collapse'))
  assert.deepEqual(await api.recognize('周深『光亮（《说好不哭》主题曲）』'), match('光亮', '周深', 'high', 'static-artist-collapse'))
  assert.deepEqual(await api.recognize('电影《海边剧场》主题曲 周董《說好不哭》'), match('说好不哭', '周杰伦', 'high', 'static-artist-collapse'))
  assert.deepEqual(await api.recognize('周董演唱電視劇《海边剧场》片尾曲《說好不哭》'), match('说好不哭', '周杰伦', 'high', 'static-artist-collapse'))
  assert.deepEqual(await api.recognize('周董演唱遥远的星际线'), match('遥远的星际线', '周杰伦', 'high', 'static-artist-collapse'))
  for (const title of ['周董很喜欢你', '周董《海边剧场》OST', 'Aimerica《残響散歌》', '《无关标题》']) {
    assert.deepEqual(await api.recognize(title), miss(), title)
  }
  for (const title of ['周董《晴天》TOP 10', '周董《晴天》３ 首', 'Vlog 周董《晴天》', '周董《晴天》《光亮》', '周董《晴天》採訪']) {
    const result = await api.recognize(title)
    assert.deepEqual(result, miss('filtered'), title)
  }
  const response = await api.songs('周杰倫', {'Accept-Encoding': 'gzip'})
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-encoding'), 'gzip')
  assert.deepEqual((await response.json()).songs, artists.周杰伦)
})

test('recognition validates HTTP method, Unicode title and body size and limits each IP', async t => {
  const directory = await fixture(t)
  const api = await routes(t, createLexiconBackend({directory}))
  const response = await fetch(api.url)
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'POST')
  assert.equal((await api.json('x', {headers: {'Content-Type': 'text/plain'}})).status, 415)
  for (const body of ['{', 'null', '{}', '{"title":42}', '{"title":" "}', '{"title":"abc\\u0000"}', '{"title":"abc\\u0085"}', '{"title":"\\ud800"}', JSON.stringify({title: '字'.repeat(257)})]) {
    assert.equal((await api.json(body)).status, 400, body)
  }
  const longBody = Buffer.from(JSON.stringify({title: '🎵'.repeat(256)}))
  const padded = size => Buffer.concat([longBody, Buffer.alloc(size - longBody.length, 32)])
  assert.equal((await api.json(padded(2048))).status, 200)
  assert.equal((await api.json(padded(2049))).status, 413)
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.alloc(2000, 32))
      controller.enqueue(Buffer.alloc(2000, 32))
      controller.close()
    }
  })
  assert.equal((await api.json(stream, {duplex: 'half'})).status, 413)

  const limited = await routes(t, createLexiconBackend({directory, requestsPerMinute: 1, clientAddress: req => req.headers['x-test-ip']}))
  const headers = ip => ({'Content-Type': 'application/json', 'X-Test-IP': ip})
  const payload = JSON.stringify({title: '未知曲目'})
  assert.equal((await limited.json(payload, {headers: headers('a')})).status, 200)
  const over = await limited.json(payload, {headers: headers('a')})
  assert.equal(over.status, 429)
  assert.equal(over.headers.get('retry-after'), '60')
  assert.equal((await limited.json(payload, {headers: headers('b')})).status, 200)
})

test('requests fall back during sync and PG errors; cached hits and traps bypass PostgreSQL', async t => {
  const directory = await fixture(t)
  const gate = Promise.withResolvers()
  let queries = 0
  let unavailable = false
  const pool = {
    async query(sql, args) {
      if (sql.startsWith('SELECT value')) return gate.promise
      if (sql.includes('pg_catalog.pg_extension')) return {rows: [{schema: 'public'}]}
      queries++
      if (unavailable) throw Object.assign(new Error('offline'), {code: '08006'})
      if (sql.includes('WITH credits')) {
        assert.ok(args[0].length <= 250)
        return {rows: [{artist: '周杰伦', credits: ['周董'], title: '晴天', norm: '晴天', popularity: 10, version}]}
      }
      assert.match(sql, /array_agg\(s.title ORDER BY s.popularity DESC, s.id ASC\)/)
      return {rows: [{version, norm: '周杰伦', artist: '周杰伦', songs: ['晴天']}]}
    }
  }
  const errors = []
  const backend = createLexiconBackend({pool, directory, onDatabaseError: error => errors.push(error.code)})
  const syncing = backend.startSync()
  const api = await routes(t, backend)
  assert.deepEqual(await api.recognize('周董《晴天》'), match('晴天', '周杰伦', 'high', 'static-artist-collapse'))
  assert.equal((await (await api.songs('周董')).json()).songs.length, artists.周杰伦.length)
  gate.resolve({rows: [{value: version}]})
  await syncing
  assert.equal(queries, 0)
  assert.deepEqual(await api.recognize('周董《晴天》花絮'), miss('filtered'))
  assert.equal(queries, 0)
  assert.deepEqual(await api.recognize('周董《晴天》'), match('晴天', '周杰伦', 'high', 'pg-artist-collapse'))
  assert.deepEqual(await api.recognize('周董《晴天》'), match('晴天', '周杰伦', 'high', 'pg-artist-collapse'))
  assert.equal(queries, 1)
  const response = await api.songs('周董', {'Accept-Encoding': 'gzip'})
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-encoding'), 'gzip')
  assert.deepEqual(await response.json(), {version, artist: '周杰伦', songs: ['晴天']})
  const unchanged = await api.songs('周董', {'If-None-Match': 'W/' + response.headers.get('etag')})
  assert.equal(unchanged.status, 304)
  assert.equal(queries, 2)

  unavailable = true
  assert.deepEqual(await api.recognize('周董《說好不哭》'), match('说好不哭', '周杰伦', 'high', 'static-artist-collapse'))
  assert.deepEqual((await (await api.songs('周杰倫')).json()).songs, artists.周杰伦)
  assert.deepEqual(errors, ['08006', '08006'])
})

test('PostgreSQL imports transactionally and recognizes with B-tree and pg_trgm', {skip: !process.env.DATABASE_URL, timeout: 30_000}, async t => {
  const directory = await fixture(t)
  const schema = 'lexicon_test_' + randomUUID().replaceAll('-', '')
  const connection = new URL(process.env.DATABASE_URL)
  const admin = new pg.Pool({connectionString: connection.href})
  await admin.query(`CREATE SCHEMA ${schema}`)
  connection.searchParams.set('options', `-c search_path=${schema}`)
  const pool = new pg.Pool({connectionString: connection.href})
  t.after(async () => {
    await pool.end()
    try {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`)
    } finally {
      await admin.end()
    }
  })

  const imports = await Promise.all([syncLexiconCatalogToPg(pool, directory), syncLexiconCatalogToPg(pool, directory)])
  assert.deepEqual(imports.map(result => result.imported).sort(), [false, true])
  const fastPath = {query: (...args) => pool.query(...args)}
  assert.deepEqual(await syncLexiconCatalogToPg(fastPath, directory), {version, imported: false})
  const counts = await pool.query(`SELECT (SELECT count(*) FROM lexicon_artists)::int AS artists,
    (SELECT count(*) FROM lexicon_songs)::int AS songs, (SELECT count(*) FROM lexicon_artist_aliases)::int AS aliases`)
  assert.deepEqual(counts.rows[0], {artists: 4, songs: 14, aliases: 2})
  const {rows: indexes} = await pool.query('SELECT indexname FROM pg_indexes WHERE schemaname = $1', [schema])
  assert.ok(indexes.some(row => row.indexname === 'idx_lexicon_songs_norm_trgm'))
  assert.ok(indexes.some(row => row.indexname === 'idx_lexicon_songs_norm'))

  const errors = []
  const backend = createLexiconBackend({pool, directory, onDatabaseError: error => errors.push(error)})
  await backend.startSync()
  const api = await routes(t, backend)
  assert.deepEqual(await api.recognize('周董《晴天》'), match('晴天', '周杰伦', 'high', 'pg-artist-collapse'))
  assert.deepEqual(await api.recognize('『残響散歌』'), match('残響散歌', 'Aimer', 'medium', 'pg-song-exact'))
  assert.deepEqual(await api.recognize('《說好不哭》'), match('说好不哭', '周杰伦', 'medium', 'pg-song-exact'))
  assert.deepEqual(await api.recognize('《深海回音》'), match('深海回音', '周深', 'medium', 'pg-song-exact'))
  assert.deepEqual(await api.recognize('《共同歌名》'), miss())
  assert.deepEqual(await api.recognize('【4K】 Northern Lights Anthem'), match('Northern Lights Anthem', '深空乐团', 'medium', 'pg-trgm'))
  assert.deepEqual(await api.recognize('星际航行日志'), match('星际航行日志', '深空乐团', 'medium', 'pg-trgm'))
  assert.deepEqual(await api.recognize('周董很喜欢你'), miss())
  assert.deepEqual(await api.recognize('周董《星际航行日志》'), miss())
  assert.deepEqual(await api.recognize('电影《海边剧场》主题曲'), miss())
  assert.equal((await api.songs('不明艺人')).status, 404)
  const artist = await api.songs('ＪＡＹ ＣＨＯＵ')
  assert.deepEqual(await artist.json(), {version, artist: '周杰伦', songs: artists.周杰伦})
  assert.deepEqual(errors, [])

  await writeCatalog(directory, nextVersion, {...artists, 周杰伦: ['同一首歌', '同一首歌']})
  await assert.rejects(syncLexiconCatalogToPg(pool, directory), {code: '23505'})
  const countAfterFailure = await pool.query('SELECT count(*)::int AS count FROM lexicon_songs')
  assert.equal(countAfterFailure.rows[0].count, 14)
  const versionAfterFailure = await pool.query("SELECT value FROM lexicon_meta WHERE key = 'catalog_version'")
  assert.equal(versionAfterFailure.rows[0].value, version)

  await writeCatalog(directory, nextVersion, {...artists, 周杰伦: ['夜曲']})
  assert.deepEqual(await syncLexiconCatalogToPg(pool, directory), {version: nextVersion, imported: true})
  assert.deepEqual(await api.recognize('周董《夜曲》'), match('夜曲', '周杰伦', 'high', 'pg-artist-collapse', nextVersion))
  await writeCatalog(directory, version)
  assert.deepEqual(await syncLexiconCatalogToPg(fastPath, directory), {version: nextVersion, imported: false})
})
