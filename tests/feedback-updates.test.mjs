import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'

const bundle = await build({
  stdin: {contents: `export * from './src/services/feedbackUpdates'; export * from './src/services/accountScope';`, resolveDir: process.cwd()},
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  define: {'import.meta.env': '{}'},
  plugins: [
    {
      name: 'feedback-updates-ipc',
      setup(builder) {
        builder.onResolve({filter: /^@tauri-apps\/api\/core$/}, () => ({path: 'ipc', namespace: 'mock'}))
        builder.onLoad({filter: /.*/, namespace: 'mock'}, () => ({contents: `export const isTauri=()=>true;export const invoke=(...args)=>globalThis.feedbackUpdateTest(...args);export const addPluginListener=()=>Promise.resolve(()=>({}));`}))
      }
    }
  ]
})
const code = bundle.outputFiles[0].text
const storageKey = 'bilimusic:feedback-read-revisions'
const previousRevision = '2026-11-29T12:34:56.123455Z'
const currentRevision = '2026-11-29T12:34:56.123456Z'
const nextRevision = '2026-11-29T12:34:56.123457Z'
const flush = () => new Promise(setImmediate)
const unread = app => [...app.useFeedbackUpdates.getState().unreadIds]

function setup(invoke, storage = new Map()) {
  globalThis.feedbackUpdateTest = invoke
  globalThis.window = Object.assign(new EventTarget(), {setInterval: () => 1, clearInterval() {}})
  globalThis.document = Object.assign(new EventTarget(), {hidden: false})
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)}})
  const module = {exports: {}}
  new Function('require', 'module', 'exports', code)(createRequire(import.meta.url), module, module.exports)
  const app = module.exports
  return {app, stop: app.startFeedbackUpdateChecks(), storage}
}

test('feedback badges are per record and survive reopening the app without resurrecting read revisions', async () => {
  const summary = [
    {localId: 'one', updateRevision: currentRevision},
    {localId: 'two', updateRevision: previousRevision}
  ]
  const invoke = async command => (command === 'feedback_account' ? {accountSession: 'a', uid: '101'} : summary)
  const first = setup(invoke)
  await flush()
  assert.deepEqual(unread(first.app), ['one', 'two'])
  first.app.reportFeedbackStatus('a', 'one', previousRevision, true)
  assert.deepEqual(unread(first.app), ['one', 'two'], 'reading a cached detail must leave newer activity unread')
  first.app.reportFeedbackStatus('a', 'one', currentRevision, true)
  assert.deepEqual(unread(first.app), ['two'])
  assert.deepEqual(JSON.parse(first.storage.get(storageKey)), [['one', currentRevision]])
  first.stop()

  const second = setup(invoke, first.storage)
  await flush()
  assert.deepEqual(unread(second.app), ['two'])
  second.app.reportFeedbackStatus('a', 'one', nextRevision)
  assert.deepEqual(unread(second.app), ['one', 'two'])
  second.stop()
})

test('polling preserves a later detail, expires missing rows, and avoids rapid duplicate requests', async t => {
  let clock = 1_000
  t.mock.method(Date, 'now', () => clock)
  let checks = 0
  let complete
  const {app, stop} = setup(async command => {
    if (command === 'feedback_account') return {accountSession: 'a', uid: '101'}
    if (++checks === 1) return [{localId: 'expired', updateRevision: previousRevision}]
    return new Promise(resolve => (complete = resolve))
  })
  await flush()
  window.dispatchEvent(new Event('focus'))
  await flush()
  assert.equal(checks, 1)
  clock += 300_001
  window.dispatchEvent(new Event('focus'))
  await flush()
  app.reportFeedbackStatus('a', 'one', nextRevision)
  complete([{localId: 'one', updateRevision: currentRevision}])
  await flush()
  assert.deepEqual(unread(app), ['one'])
  assert.equal(app.useFeedbackUpdates.getState().updates.get('one'), nextRevision)
  stop()
})

test('switching accounts immediately clears the dot and rejects late snapshots and detail reads', async () => {
  let session = 'a'
  let completeFirst
  const {app, stop} = setup(async (command, args) => {
    if (command === 'feedback_account') return {accountSession: session, uid: '1'}
    return args.accountSession === 'a' ? new Promise(resolve => (completeFirst = resolve)) : []
  })
  await flush()
  app.reportFeedbackStatus('a', 'one', previousRevision)
  assert.deepEqual(unread(app), ['one'])
  app.advanceAccountEpoch()
  assert.deepEqual(unread(app), [])
  session = 'b'
  window.dispatchEvent(new Event('bilimusic-account-changed'))
  completeFirst([{localId: 'one', updateRevision: currentRevision}])
  await flush()
  app.reportFeedbackStatus('a', 'one', currentRevision, true)
  assert.deepEqual(unread(app), [])
  assert.equal(app.useFeedbackUpdates.getState().accountSession, 'b')
  stop()
})
