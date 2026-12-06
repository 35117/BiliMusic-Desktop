import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'esbuild'

const {outputFiles} = await build({
  entryPoints: ['src/features/lyrics/lyricsMediaMode.ts'],
  bundle: true,
  format: 'esm',
  write: false
})
const {nextLyricsMediaPreference, shouldLoadLyricsVideo} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)

test('an offline play click leaves the cover preference intact', () => {
  assert.equal(nextLyricsMediaPreference('cover', true), undefined)
  assert.equal(nextLyricsMediaPreference('cover', false), 'video')
})

test('cancel uses the saved video preference even when a failed video is showing the cover', () => {
  for (const offline of [false, true]) {
    const next = nextLyricsMediaPreference('video', offline)
    assert.equal(next, 'cover')
    assert.equal(shouldLoadLyricsVideo(next, offline, true, 123), false)
  }
})

test('reopening lyrics with a saved video preference defers loading until online', () => {
  assert.equal(shouldLoadLyricsVideo('video', true, false, 123), false)
  assert.equal(shouldLoadLyricsVideo('video', true, true, 123), false)
  assert.equal(shouldLoadLyricsVideo('video', false, true, 123), true)
})
