import assert from 'node:assert/strict'
import test from 'node:test'
import {build} from 'esbuild'

const {outputFiles} = await build({
  entryPoints: ['src/features/plugins/downloadEvents.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [
    {
      name: 'download-event-fixture',
      setup(plugin) {
        plugin.onResolve({filter: /services\/(?:accountScope|desktopApi)$/}, args => ({path: args.path, namespace: 'fixture'}))
        plugin.onLoad({filter: /accountScope$/, namespace: 'fixture'}, () => ({contents: 'export const accountEpoch = () => globalThis.downloadFixture.account'}))
        plugin.onLoad({filter: /desktopApi$/, namespace: 'fixture'}, () => ({
          contents: `
        export const DOWNLOAD_ACTIVITY_EVENT = 'bilimusic-download-activity'
        export const hasActiveDownloads = () => false
        export const listDownloads = () => globalThis.downloadFixture.list()
      `
        }))
      }
    }
  ]
})
const {installDownloadEvents} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
const tick = () => new Promise(resolve => setImmediate(resolve))

test('download subscriptions ignore historical rows, report progress and removal, and isolate account changes', async () => {
  const window = new EventTarget()
  const pending = []
  const events = []
  const oldWindow = globalThis.window
  const fixture = {account: 1, list: () => new Promise(resolve => pending.push(resolve))}
  globalThis.window = window
  globalThis.downloadFixture = fixture
  let subscribed = true
  const observer = installDownloadEvents(
    () => subscribed,
    (...entry) => events.push(entry)
  )
  const downloading = {id: 'local', status: 'downloading', receivedBytes: 20, totalBytes: 100}
  try {
    observer.refresh()
    pending.shift()([downloading])
    await tick()
    assert.deepEqual(events, [])

    window.dispatchEvent(new Event('bilimusic-download-activity'))
    const completed = {...downloading, status: 'completed', receivedBytes: 100}
    pending.shift()([completed])
    await tick()
    assert.deepEqual(events, [[completed, false]])

    window.dispatchEvent(new Event('bilimusic-offline-files-changed'))
    pending.shift()([])
    await tick()
    assert.deepEqual(events, [
      [completed, false],
      [completed, true]
    ])

    window.dispatchEvent(new Event('bilimusic-download-activity'))
    fixture.account = 2
    observer.refresh()
    pending.shift()([{...completed, id: 'old-account'}])
    await tick()
    pending.shift()([{...completed, id: 'new-account'}])
    await tick()
    assert.equal(events.length, 2)
    subscribed = false
    window.dispatchEvent(new Event('bilimusic-download-activity'))
    assert.equal(pending.length, 0)
  } finally {
    observer.stop()
    globalThis.window = oldWindow
    delete globalThis.downloadFixture
  }
})
