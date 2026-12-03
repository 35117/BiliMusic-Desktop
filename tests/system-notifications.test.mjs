import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'

const bundle = await build({
  stdin: {
    contents: `export * from './src/services/systemNotifications'; export {notificationHandlers} from './src/features/plugins/notifications';`,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  define: {'import.meta.env': '{}'},
  plugins: [
    {
      name: 'system-notifications-mocks',
      setup(builder) {
        builder.onResolve({filter: /^@tauri-apps\/api\/core$/}, () => ({path: 'ipc', namespace: 'mock'}))
        builder.onResolve({filter: /^\.\/platform$/}, () => ({path: 'platform', namespace: 'mock'}))
        builder.onResolve({filter: /^@tauri-apps\/plugin-notification$/}, () => ({path: 'notification', namespace: 'mock'}))
        builder.onLoad({filter: /.*/, namespace: 'mock'}, ({path}) => {
          if (path === 'ipc') {
            return {contents: 'export const isTauri = () => globalThis.systemNotificationTest.tauri; export const invoke = () => Promise.reject(new Error("Unexpected IPC call"))'}
          }
          if (path === 'platform') return {contents: 'export const isOHOS = globalThis.systemNotificationTest.ohos'}
          return {
            contents: `export const isPermissionGranted = () => globalThis.systemNotificationTest.isPermissionGranted()
export const requestPermission = () => globalThis.systemNotificationTest.requestPermission()
export const sendNotification = options => globalThis.systemNotificationTest.sendNotification(options)`
          }
        })
      }
    }
  ]
})
const code = bundle.outputFiles[0].text

function setup({tauri = true, ohos = false, granted = true, permission = 'granted', fail = false} = {}) {
  const calls = {sent: [], requested: 0}
  globalThis.systemNotificationTest = {
    tauri,
    ohos,
    async isPermissionGranted() {
      if (fail) throw new Error('ipc failed')
      return granted
    },
    async requestPermission() {
      calls.requested++
      return permission
    },
    sendNotification(options) {
      calls.sent.push(options)
    }
  }
  const module = {exports: {}}
  new Function('require', 'module', 'exports', code)(createRequire(import.meta.url), module, module.exports)
  return {app: module.exports, calls}
}

test('reports granted and prompt permission and requests the system dialog once', async () => {
  const granted = setup()
  assert.equal(granted.app.systemNotificationsSupported(), true)
  assert.equal(await granted.app.systemNotificationPermission(), 'granted')
  assert.equal(await granted.app.requestSystemNotificationPermission(), 'granted')

  const prompt = setup({granted: false})
  assert.equal(await prompt.app.systemNotificationPermission(), 'prompt')
  assert.equal(await prompt.app.requestSystemNotificationPermission(), 'granted')
  assert.equal(prompt.calls.requested, 1)

  const denied = setup({granted: false, permission: 'denied'})
  assert.equal(await denied.app.requestSystemNotificationPermission(), 'denied')
})

test('sends through the plugin only while the system permission is granted', async () => {
  const allowed = setup()
  assert.equal(await allowed.app.sendSystemNotification({title: 'BiliMusic', body: 'Done'}), 'sent')
  assert.deepEqual(allowed.calls.sent, [{title: 'BiliMusic', body: 'Done'}])

  const denied = setup({granted: false})
  assert.equal(await denied.app.sendSystemNotification({title: 'BiliMusic'}), 'permission_denied')
  assert.equal(denied.calls.sent.length, 0)
})

test('unsupported platforms and plugin failures return explicit results', async () => {
  assert.equal(setup({ohos: true}).app.systemNotificationsSupported(), false)
  assert.equal(await setup({ohos: true}).app.sendSystemNotification({title: 'BiliMusic'}), 'unsupported')
  assert.equal(setup({tauri: false}).app.systemNotificationsSupported(), false)
  assert.equal(await setup({tauri: false}).app.systemNotificationPermission(), 'unsupported')
  assert.equal(await setup({fail: true}).app.systemNotificationPermission(), 'unsupported')
  assert.equal(await setup({fail: true}).app.sendSystemNotification({title: 'BiliMusic'}), 'failed')
})

test('plugin notifications accept a 500-character body and reject longer bodies before sending', async () => {
  const {app, calls} = setup()
  const send = app.notificationHandlers['notifications.send']
  const session = {check() {}}
  const body = 'a'.repeat(500)
  await send(session, {args: [{title: 'BiliMusic', body}]})
  await assert.rejects(send(session, {args: [{title: 'BiliMusic', body: body + 'a'}]}), {code: 'invalid_argument'})
  assert.deepEqual(calls.sent, [{title: 'BiliMusic', body}])
})
