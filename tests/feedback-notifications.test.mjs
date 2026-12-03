import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'

const bundle = await build({
  stdin: {contents: `export * from './src/services/feedbackNotifications';`, resolveDir: process.cwd(), loader: 'ts'},
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  define: {'import.meta.env': '{}'},
  plugins: [
    {
      name: 'feedback-notifications-mocks',
      setup(builder) {
        builder.onResolve({filter: /^@tauri-apps\/api\/core$/}, () => ({path: 'ipc', namespace: 'mock'}))
        builder.onResolve({filter: /^\.\/platform$/}, () => ({path: 'platform', namespace: 'mock'}))
        builder.onResolve({filter: /^@tauri-apps\/plugin-notification$/}, () => ({path: 'notification', namespace: 'mock'}))
        builder.onLoad({filter: /.*/, namespace: 'mock'}, ({path}) => {
          if (path === 'ipc') return {contents: 'export const isTauri = () => true'}
          if (path === 'platform') return {contents: 'export const isOHOS = false'}
          return {
            contents: `export const isPermissionGranted = () => globalThis.notificationTest.isPermissionGranted()
export const requestPermission = () => globalThis.notificationTest.requestPermission()
export const sendNotification = options => globalThis.notificationTest.sendNotification(options)`
          }
        })
      }
    }
  ]
})
const code = bundle.outputFiles[0].text
const previousRevision = '2026-11-29T12:34:56.123455Z'
const currentRevision = '2026-11-29T12:34:56.123456Z'
const nextRevision = '2026-11-29T12:34:56.123457Z'

function setup({granted = true, permission = 'granted', storage = new Map()} = {}) {
  const state = {granted, permission}
  const calls = {granted: 0, requested: 0, sent: []}
  globalThis.notificationTest = {
    async isPermissionGranted() {
      calls.granted++
      return state.granted
    },
    async requestPermission() {
      calls.requested++
      return state.permission
    },
    sendNotification(options) {
      calls.sent.push(options)
    }
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    }
  })
  const module = {exports: {}}
  new Function('require', 'module', 'exports', code)(createRequire(import.meta.url), module, module.exports)
  return {app: module.exports, calls, state, storage}
}

test('enabling the preference asks for system permission and stores the choice', async () => {
  const {app, calls, storage} = setup({granted: false})
  assert.equal(app.feedbackNotificationsSupported(), true)
  assert.equal(app.feedbackNotificationsEnabled(), false)
  assert.deepEqual(await app.setFeedbackNotificationsEnabled(true), {enabled: true})
  assert.equal(calls.requested, 1)
  assert.equal(app.feedbackNotificationsEnabled(), true)
  assert.equal(storage.get('bilimusic:feedback-notifications'), '1')
  assert.deepEqual(await app.setFeedbackNotificationsEnabled(false), {enabled: false})
  assert.equal(app.feedbackNotificationsEnabled(), false)
  assert.equal(storage.has('bilimusic:feedback-notifications'), false)
})

test('a denied system permission leaves notifications off', async () => {
  const {app, calls, storage} = setup({granted: false, permission: 'denied'})
  assert.deepEqual(await app.setFeedbackNotificationsEnabled(true), {enabled: false, reason: 'denied'})
  assert.equal(calls.requested, 1)
  assert.equal(app.feedbackNotificationsEnabled(), false)
  assert.equal(storage.has('bilimusic:feedback-notifications'), false)
})

test('revisions are recorded once and only newer ones produce a notification', async () => {
  const {app, calls, storage} = setup()
  await app.setFeedbackNotificationsEnabled(true)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', currentRevision]])), 1)
  await app.notifyFeedbackUpdateProgress(1)
  assert.equal(calls.sent.length, 1)
  assert.match(calls.sent[0].body, /新的处理进展/)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', currentRevision]])), 0)
  await app.notifyFeedbackUpdateProgress(0)
  assert.equal(calls.sent.length, 1)
  assert.equal(
    app.recordFeedbackUpdateRevisions(
      new Map([
        ['one', nextRevision],
        ['two', previousRevision]
      ])
    ),
    2
  )
  await app.notifyFeedbackUpdateProgress(2)
  assert.equal(calls.sent.length, 2)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', currentRevision]])), 0)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['two', currentRevision]])), 1)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', nextRevision]])), 0, 'older revisions never replace a recorded newer one')
  assert.deepEqual(
    [...JSON.parse(storage.get('bilimusic:feedback-notified-revisions'))].sort(),
    [
      ['one', nextRevision],
      ['two', currentRevision]
    ].sort()
  )
})

test('recording while notifications are off does not replay when they are turned on later', async () => {
  const {app, calls} = setup()
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', currentRevision]])), 1)
  await app.notifyFeedbackUpdateProgress(1)
  assert.equal(calls.sent.length, 0)
  await app.setFeedbackNotificationsEnabled(true)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', currentRevision]])), 0)
  await app.notifyFeedbackUpdateProgress(0)
  assert.equal(calls.sent.length, 0)
  assert.equal(app.recordFeedbackUpdateRevisions(new Map([['one', nextRevision]])), 1)
  await app.notifyFeedbackUpdateProgress(1)
  assert.equal(calls.sent.length, 1)
})

test('aggregated progress uses the feedback count and skips delivery without permission', async () => {
  const {app, calls, state} = setup()
  await app.setFeedbackNotificationsEnabled(true)
  assert.equal(
    app.recordFeedbackUpdateRevisions(
      new Map([
        ['one', currentRevision],
        ['two', nextRevision]
      ])
    ),
    2
  )
  state.granted = false
  await app.notifyFeedbackUpdateProgress(2)
  assert.equal(calls.sent.length, 0, 'a revoked permission suppresses delivery')
  state.granted = true
  await app.notifyFeedbackUpdateProgress(2)
  assert.equal(calls.sent.length, 1)
  assert.match(calls.sent[0].body, /2 条反馈/)
})
