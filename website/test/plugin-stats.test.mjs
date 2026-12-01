import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync, randomUUID, sign} from 'node:crypto'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import pg from 'pg'
import {createPluginWriteLimiter, createPublishedPluginLookup, getPluginStats, initializePluginStats, recordPluginDownloads, savePluginRating, validateDownloadReceipts, validateRating} from '../plugin-stats.mjs'

const receipt = () => ({id: 'demo.sample', version: '1.0.0', receiptId: randomUUID()})
const rating = () => ({id: 'demo.sample', score: 4, key: randomUUID()})

test('plugin stats validate exact anonymous receipt and rating fields and bounds', () => {
  const entry = receipt()
  assert.deepEqual(validateDownloadReceipts({receipts: [entry, entry]}), [entry])
  assert.throws(() => validateDownloadReceipts({receipts: Array.from({length: 21}, receipt)}), {status: 400})
  for (const invalid of [{id: '../sample'}, {version: '00.1.0'}, {receiptId: 'abc'}, {deviceId: '1'}]) {
    assert.throws(() => validateDownloadReceipts({receipts: [{...entry, ...invalid}]}), {status: 400})
  }
  assert.throws(() => validateDownloadReceipts({receipts: [entry, {...entry, version: '2.0.0'}]}), {status: 400})
  const vote = rating()
  assert.deepEqual(validateRating(vote), vote)
  for (const score of [0, 6, 3.5, '5']) assert.throws(() => validateRating({...vote, score}), {status: 400})
  assert.throws(() => validateRating({...vote, uid: '42'}), {status: 400})
})

test('plugin stats address limits reset each minute and remain separate per action', () => {
  let timestamp = 1_000
  const admit = createPluginWriteLimiter(() => timestamp)
  for (let i = 0; i < 3; i++) admit('address-1', 'download', 20)
  assert.throws(() => admit('address-1', 'download', 1), {status: 429, retryAfter: 59})
  admit('address-2', 'download', 20)
  for (let i = 0; i < 12; i++) admit('address-1', 'rating')
  assert.throws(() => admit('address-1', 'rating'), {status: 429, retryAfter: 59})
  timestamp = 60_000
  assert.doesNotThrow(() => admit('address-1', 'rating'))
})

test('stats look up historical plugin versions only from a consistent publication', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bili-plugin-stats-'))
  try {
    const index = Buffer.from(JSON.stringify({schemaVersion: 1, expiresAt: 0, plugins: [{id: 'demo.sample', releases: [{version: '2.0.0'}, {version: '1.0.0'}]}], revoked: [{id: 'demo.sample', version: '1.0.0'}]}))
    const {privateKey} = generateKeyPairSync('ed25519')
    await writeFile(join(folder, 'index.json'), index)
    await writeFile(join(folder, 'catalog.json'), JSON.stringify({payload: index.toString('base64'), signature: sign(null, index, privateKey).toString('base64')}))
    const read = createPublishedPluginLookup(folder)
    assert.deepEqual([...(await read()).get('demo.sample')], ['2.0.0', '1.0.0'])
    await writeFile(join(folder, 'index.json'), '{}')
    await assert.rejects(read(), {status: 503})
    await writeFile(join(folder, 'index.json'), index)

    const current = Buffer.from(JSON.stringify({schemaVersion: 2, signingEpoch: 1, plugins: [{hostApiVersion: 1, entry: {id: 'demo.sample', releases: [{version: '3.0.0'}, {version: '2.0.0'}, {version: '1.0.0'}]}}]}))
    await writeFile(join(folder, 'index-v2.json'), current)
    const replacement = generateKeyPairSync('ed25519').privateKey
    await writeFile(join(folder, 'catalog-v2.json'), JSON.stringify({payload: current.toString('base64'), signature: sign(null, current, replacement).toString('base64')}))
    assert.deepEqual([...(await read()).get('demo.sample')], ['3.0.0', '2.0.0', '1.0.0'])

    const desktop = Buffer.from(JSON.stringify({schemaVersion: 3, plugins: [{id: 'demo.sample', releases: [{version: '4.0.0'}]}]}))
    const desktopSigner = generateKeyPairSync('ed25519').privateKey
    await writeFile(join(folder, 'index-v3.json'), desktop)
    await writeFile(
      join(folder, 'catalog-v3.json'),
      JSON.stringify({
        payload: desktop.toString('base64'),
        signature: sign(null, desktop, desktopSigner).toString('base64')
      })
    )
    assert.deepEqual([...(await read()).get('demo.sample')], ['4.0.0', '3.0.0', '2.0.0', '1.0.0'])
    await writeFile(join(folder, 'index-v2.json'), '{}')
    await assert.rejects(read(), {status: 503})
  } finally {
    await rm(folder, {recursive: true, force: true})
  }
})

test('plugin counters deduplicate concurrent downloads and rating edits on PostgreSQL', {skip: !process.env.DOWNLOAD_STATS_TEST_DATABASE_URL, timeout: 15_000}, async () => {
  const connection = new URL(process.env.DOWNLOAD_STATS_TEST_DATABASE_URL)
  const admin = new pg.Pool({connectionString: connection.href})
  const schema = `plugin_stats_${randomUUID().replaceAll('-', '')}`
  connection.searchParams.set('options', `-c search_path=${schema}`)
  const db = new pg.Pool({connectionString: connection.href})
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    await initializePluginStats(db)
    const known = new Map([
      ['demo.sample', new Set(['1.0.0', '2.0.0'])],
      ['test.plugin', new Set(['1.0.0'])]
    ])
    const first = receipt()
    const mirror = {...receipt(), version: '2.0.0'}
    const unknown = {...receipt(), version: '3.0.0'}
    const duplicateWithConflict = {...first, id: 'test.plugin'}
    const submissions = await Promise.all(Array.from({length: 10}, () => recordPluginDownloads(db, [first, mirror, unknown], known)))
    for (const accepted of submissions) assert.deepEqual(new Set(accepted), new Set([first.receiptId, mirror.receiptId]))
    assert.deepEqual(await recordPluginDownloads(db, [duplicateWithConflict], known), [])
    const vote = rating()
    assert.deepEqual(await savePluginRating(db, vote), {average: 4, count: 1})
    await Promise.all(Array.from({length: 10}, () => savePluginRating(db, {...vote, score: 2})))
    assert.deepEqual(await savePluginRating(db, {...rating(), score: 5}), {average: 3.5, count: 2})
    assert.deepEqual(await getPluginStats(db), {counts: {'demo.sample': 2}, ratings: {'demo.sample': {average: 3.5, count: 2}}, available: true})
  } finally {
    await db.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  }
})
