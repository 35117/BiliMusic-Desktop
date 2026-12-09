import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp, rename, rm, writeFile} from 'node:fs/promises'
import {createServer, get} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {gzipSync} from 'node:zlib'
import {createArtistSongsHandler} from '../music-lexicon-catalog.mjs'

const route = '/api/v1/lexicon/artist-songs'
const indexName = 'artist-songs.idx.json'
const dataName = 'artist-songs.dat'

async function makeCatalog(directory, version, songs = ['晴天', '七里香']) {
  const payload = {version, artist: '周杰伦', songs}
  const other = gzipSync(JSON.stringify({version, artist: 'Aimer', songs: ['残響散歌']}), {level: 1})
  const bytes = gzipSync(JSON.stringify(payload), {level: 1})
  const index = {
    schemaVersion: 1,
    version,
    artistCount: 2,
    songCount: songs.length + 1,
    aliases: {jaychou: '周杰伦', 周董: '周杰伦'},
    entries: {aimer: [0, other.length], 周杰伦: [other.length, bytes.length]}
  }
  for (const [file, contents] of [
    [dataName, Buffer.concat([other, bytes])],
    [indexName, JSON.stringify(index)]
  ]) {
    await writeFile(join(directory, file + '.new'), contents)
    await rename(join(directory, file + '.new'), join(directory, file))
  }
  return {bytes, payload}
}

function rawGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = get({host: '127.0.0.1', port, path, headers}, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve({status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks)}))
    })
    request.on('error', reject)
  })
}

test('website serves only the requested gzip range and reloads published catalog indexes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bilimusic-catalog-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const initial = await makeCatalog(directory, '2026.12.10.1')
  const reservation = createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const {port} = reservation.address()
  await new Promise(resolve => reservation.close(resolve))
  const processHandle = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('../', import.meta.url),
    env: {...process.env, PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: '', MUSIC_LEXICON_DATA_DIR: directory},
    stdio: 'ignore'
  })
  t.after(() => processHandle.kill())
  const lookup = (artist, headers) => rawGet(port, route + '?artist=' + encodeURIComponent(artist), headers)
  let exact
  for (let attempt = 0; attempt < 30 && !exact; attempt++) {
    exact = await lookup('周杰伦', {'Accept-Encoding': 'br, gzip'}).catch(() => undefined)
    if (!exact) await delay(30)
  }
  assert.equal(exact?.status, 200)
  assert.equal(exact.headers['content-encoding'], 'gzip')
  assert.equal(exact.headers['cache-control'], 'public, max-age=86400')
  assert.equal(exact.headers.vary, 'Accept-Encoding')
  assert.deepEqual(exact.body, initial.bytes)
  assert.equal(exact.headers.etag, '"2026.12.10.1:%E5%91%A8%E6%9D%B0%E4%BC%A6"')

  for (const name of ['周杰倫', '周董', 'ＪＡＹ　ＣＨＯＵ']) {
    const alias = await lookup(name, {'Accept-Encoding': 'gzip;q=0, *;q=1'})
    assert.equal(alias.status, 200)
    assert.equal(alias.headers['content-encoding'], undefined)
    assert.deepEqual(JSON.parse(alias.body), initial.payload)
  }
  const unchanged = await lookup('Jay Chou', {'If-None-Match': '"other", W/' + exact.headers.etag})
  assert.equal(unchanged.status, 304)
  assert.equal(unchanged.body.length, 0)
  assert.equal(unchanged.headers.etag, exact.headers.etag)

  const missing = await lookup('Unknown Artist')
  assert.equal(missing.status, 404)
  assert.deepEqual(JSON.parse(missing.body), {error: '未找到该歌手曲目'})
  for (const invalid of ['', 'x'.repeat(65), '周杰伦\u0000', '周杰伦\n', ' '.repeat(65) + '周杰伦']) {
    assert.equal((await lookup(invalid)).status, 400, JSON.stringify(invalid))
  }
  assert.equal((await rawGet(port, route)).status, 400)
  assert.equal((await rawGet(port, route + '?artist=Aimer&artist=x')).status, 400)
  assert.equal((await rawGet(port, '/data/music-lexicon/' + dataName)).status, 404)

  const updated = await makeCatalog(directory, '2026.12.10.2', ['夜曲'])
  const response = await lookup('Jay Chou', {'Accept-Encoding': 'gzip', 'If-None-Match': exact.headers.etag})
  assert.equal(response.status, 200)
  assert.notEqual(response.headers.etag, exact.headers.etag)
  assert.deepEqual(response.body, updated.bytes)
})

test('catalog throttles repeated requests per client', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bilimusic-catalog-limit-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await makeCatalog(directory, '2026.12.10.1')
  const handle = createArtistSongsHandler({directory, requestsPerMinute: 1})
  const server = createServer((req, res) => {
    void handle(req, res, new URL(req.url, 'http://localhost'))
  }).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const {port} = server.address()
  assert.equal((await rawGet(port, route + '?artist=Aimer')).status, 200)
  const limited = await rawGet(port, route + '?artist=Aimer')
  assert.equal(limited.status, 429)
  assert.equal(limited.headers['retry-after'], '60')
})
