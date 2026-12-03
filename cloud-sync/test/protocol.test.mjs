import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {validateSnapshot} from '../protocol.mjs'
const trackId = 'bilibili:BV1:1'
const trackKey = `track:${trackId}`
function base(extra = {}) {
  return {
    schema: 1,
    uid: '42',
    records: {
      [trackKey]: {kind: 'track', fields: {id: trackId, bvid: 'BV1', cid: 1}},
      [`favorite:${trackId}`]: {kind: 'favorite', fields: {trackId}},
      ...extra
    }
  }
}
const historySnapshot = fields => base({[`history:${trackId}`]: {kind: 'history', fields: {trackId, ...fields}}})
const collectionSnapshot = reference =>
  base({
    [`collection:${reference}`]: {kind: 'collection', fields: {bvid: reference, folderId: ''}}
  })
const reviver = value => validateSnapshot(structuredClone(value), '42')

test('played-at timestamps accept exactly the second and millisecond shapes', () => {
  for (const playedAt of ['2026-10-28 01:00:00', '2026-10-28 01:00:00.000', '2026-10-28 01:00:00.999']) assert.doesNotThrow(() => reviver(historySnapshot({playedAt})))
  for (const playedAt of [
    '2026-10-28 01:00:00.',
    '2026-10-28 01:00:00.1',
    '2026-10-28 01:00:00.1234',
    '2026-10-28T01:00:00',
    '2026-10-28 01:00:0',
    '2026-10-28 01:00:00.12a',
    '2026-10-28 01:00:00 ',
    '2026-10-28 01:00:00\n',
    '2026-10-28 01:00:00+00:00',
    '２０２６-10-28 01:00:00',
    '2026-1a-28 01:00:00',
    '2026-10-28_01:00:00',
    '2026-10-28 01-00-00'
  ]) {
    assert.throws(() => reviver(historySnapshot({playedAt})), undefined, playedAt)
  }
  assert.throws(() => reviver(historySnapshot({playedAt: 1700000000})))
})

test('played-at validation stays linear on adversarial long input', {timeout: 5000}, () => {
  for (const playedAt of [`2026-10-28 01:00:00.${'1'.repeat(1000000)}`, `2026-10-28 01:00:00${'9'.repeat(1000000)}`, `${'2'.repeat(1000000)}`]) assert.throws(() => reviver(historySnapshot({playedAt})))
})

test('collection references enforce numeric bounds without accepting leading zeros', () => {
  for (const reference of ['up:9223372036854775807', 'season:9223372036854775807:1', `BV${'a'.repeat(30)}`]) assert.doesNotThrow(() => reviver(collectionSnapshot(reference)), reference)
  for (const reference of ['up:9223372036854775808', 'up:0', 'up:01', 'up:', 'season:9223372036854775808:1', 'season:1:9223372036854775808', 'season:0:1', 'season:1:0', `BV${'a'.repeat(31)}`, 'BV']) assert.throws(() => reviver(collectionSnapshot(reference)), undefined, reference)
})

test('history resume values enforce the millisecond window and safe integers', () => {
  for (const resume of ['1:0', '1794355030000:604800000']) assert.doesNotThrow(() => reviver(historySnapshot({playedAt: '2026-10-28 01:00:00', resume})))
  for (const resume of ['0:0', '1:-1', '1:604800001', 'abc', '', '1', '1:2:3', ' 1:2', '99999999999999999999:0']) assert.throws(() => reviver(historySnapshot({playedAt: '2026-10-28 01:00:00', resume})), undefined, resume)
})

test('collection checkpoints keep the reference, collection and part bounds consistent', () => {
  const reference = 'season:42:73'
  const snapshot = base({
    [`collection:${reference}`]: {kind: 'collection', fields: {bvid: reference, folderId: ''}},
    [`collectionProgress:${reference}`]: {kind: 'collectionProgress', fields: {reference, checkpoint: '1794355030000:BV123:7:85000'}}
  })
  assert.doesNotThrow(() => reviver(snapshot))
  const invalidCheckpoints = ['0:BV123:7:85000', '1794355030000:BV123:7:-1', '1794355030000:BV123:0:85000', '1794355030000:BV123:7:604800001', '1794355030000:season:1:2:7:85000', '1794355030000:BV123:7']
  for (const checkpoint of invalidCheckpoints) {
    const broken = structuredClone(snapshot)
    broken.records[`collectionProgress:${reference}`].fields.checkpoint = checkpoint
    assert.throws(() => validateSnapshot(broken, '42'), undefined, checkpoint)
  }
  const mismatched = structuredClone(snapshot)
  mismatched.records[`collectionProgress:${reference}`].fields.reference = 'BV999'
  assert.throws(() => validateSnapshot(mismatched, '42'))
  const missingCollection = structuredClone(snapshot)
  delete missingCollection.records[`collection:${reference}`]
  assert.throws(() => validateSnapshot(missingCollection, '42'))
})

test('cover URLs only accept public https origins', () => {
  const playlist = (coverUrl, extra = {}) => {
    const id = randomUUID()
    return base({[`playlist:${id}`]: {kind: 'playlist', fields: {id, name: 'List', coverUrl, ...extra}}})
  }
  assert.doesNotThrow(() => reviver(playlist('https://i0.hdslb.com/cover.jpg')))
  assert.doesNotThrow(() => reviver(playlist(null)))
  assert.doesNotThrow(() => reviver(playlist('')))
  const insecureCover = scheme => `${scheme}://i0.hdslb.com/cover.jpg`
  // Build the userinfo URL at runtime so the source never embeds a credential.
  const userInfoCover = new URL('https://i0.hdslb.com/cover.jpg')
  userInfoCover.username = 'user'
  userInfoCover.password = 'secret'
  for (const coverUrl of [insecureCover('http'), userInfoCover.href, 'https://localhost/cover.jpg', 'https://127.0.0.1/cover.jpg', 'https://[::1]/cover.jpg', 'not a url']) assert.throws(() => reviver(playlist(coverUrl)), undefined, coverUrl)
  const track = base()
  track.records[trackKey].fields.overrideCover = insecureCover('ftp')
  assert.throws(() => validateSnapshot(track, '42'))
})

test('record shapes reject unknown kinds, extra keys, array fields and oversized keys/values', () => {
  assert.throws(() => reviver(base({mystery: {kind: 'mystery', fields: {}}})))
  const extraKey = base()
  extraKey.records[trackKey].extra = true
  assert.throws(() => validateSnapshot(extraKey, '42'))
  const arrayFields = base()
  arrayFields.records[trackKey].fields = []
  assert.throws(() => validateSnapshot(arrayFields, '42'))
  const longKey = base({[`favorite:${'x'.repeat(240)}`]: {kind: 'favorite', fields: {trackId}}})
  assert.throws(() => validateSnapshot(longKey, '42'))
  const longValue = base()
  longValue.records[trackKey].fields.overrideTitle = 'x'.repeat(4097)
  assert.throws(() => validateSnapshot(longValue, '42'))
  const arrayRecords = base()
  arrayRecords.records = []
  assert.throws(() => validateSnapshot(arrayRecords, '42'))
})

test('per-kind record limits fail with the offending kind in the error', () => {
  const folders = {}
  for (let i = 0; i < 101; i++) {
    const id = randomUUID()
    folders[`collectionFolder:${id}`] = {kind: 'collectionFolder', fields: {id, name: `Group ${i}`}}
  }
  assert.throws(() => reviver(base(folders)), /collectionFolder超过数量上限100/)
})
