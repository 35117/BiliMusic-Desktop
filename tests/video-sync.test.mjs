import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'

const output = await build({entryPoints: ['src/features/lyrics/videoSync.ts'], bundle: true, write: false, format: 'esm'})
const {createBufferedFrameWatch, synchronizeVideo} = await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)
function video(overrides = {}) {
  return {
    readyState: 4,
    seeking: false,
    currentTime: 10,
    playbackRate: 1,
    paused: true,
    buffered: {length: 0},
    plays: 0,
    pause() {
      this.paused = true
    },
    async play() {
      this.paused = false
      this.plays++
    },
    ...overrides
  }
}

test('initial sync seeks once after metadata is available', () => {
  const element = video({readyState: 1})
  synchronizeVideo(element, 90, true, 90, true)
  assert.equal(element.currentTime, 90)
  element.seeking = true
  synchronizeVideo(element, 90.5, true, 90)
  assert.equal(element.currentTime, 90)
})
test('buffering does not trigger repeated seeks or play requests', () => {
  const element = video({readyState: 1})
  synchronizeVideo(element, 15, true, 15)
  synchronizeVideo(element, 15.25, true, 15)
  assert.equal(element.currentTime, 10)
  assert.equal(element.plays, 0)
})
test('already aligned first frame does not trigger another startup seek', () => {
  let seeks = 0
  const element = video({currentTime: 0})
  Object.defineProperty(element, 'currentTime', {
    get: () => 0,
    set: () => {
      seeks++
    }
  })
  synchronizeVideo(element, 0.1, true, 0.1, true)
  assert.equal(seeks, 0)
  assert.equal(element.plays, 1)
})
test('a short audio lead at startup keeps the initial video request', () => {
  const element = video({readyState: 1, currentTime: 0})
  const startup = {waitForDecodedFrame: false}
  assert.equal(synchronizeVideo(element, 0.8, true, 0.6, true, 0.2, 1, startup), true)
  element.readyState = 2
  assert.equal(synchronizeVideo(element, 0.9, true, 0.8, true, 0.1, 1, startup), false)
  assert.equal(element.currentTime, 0)
  synchronizeVideo(element, 12, true, 0.8, false, 0.25, 1, startup)
  assert.equal(element.currentTime, 12)
})

test('old car WebView defers initial alignment at metadata and seeks when a frame is decoded', () => {
  const element = video({currentTime: 0, readyState: 1, paused: false})
  const startup = {waitForDecodedFrame: true}
  const initialAlignment = synchronizeVideo(element, 4, true, 3.75, true, 0.25, 1, startup)
  assert.equal(initialAlignment, true)
  assert.equal(element.currentTime, 0)
  const pendingAlignment = synchronizeVideo(element, 34, true, 4, initialAlignment, 0.25, 1, startup)
  assert.equal(pendingAlignment, true)
  assert.equal(element.currentTime, 0)
  element.readyState = 2
  assert.equal(synchronizeVideo(element, 34.25, true, 34, pendingAlignment, 0.25, 1, startup), false)
  assert.equal(element.currentTime, 34.25)
})
test('small drift adjusts playback speed without discarding buffered frames', () => {
  const element = video()
  synchronizeVideo(element, 10.5, true, 10.25)
  assert.equal(element.currentTime, 10)
  assert.equal(element.playbackRate, 1.06)
  assert.equal(element.plays, 1)
})
test('audio timeline jumps seek video and pause follows the audio master', () => {
  const element = video({paused: false})
  synchronizeVideo(element, 80, true, 10)
  assert.equal(element.currentTime, 80)
  synchronizeVideo(element, 80, false, 80)
  assert.equal(element.paused, true)
  assert.equal(element.playbackRate, 1)
})

test('slow first-frame loading re-aligns the video after the initial metadata seek', () => {
  const element = video({readyState: 1, currentTime: 0})
  const startup = {waitForDecodedFrame: false}
  const cooldown = {now: 0}
  let pending = synchronizeVideo(element, 5, true, 5, true, 0, 1, startup, cooldown)
  assert.equal(pending, true)
  assert.equal(element.currentTime, 5)

  pending = synchronizeVideo(element, 10, true, 5, pending, 5, 1, startup, cooldown)
  assert.equal(pending, true)
  assert.equal(element.currentTime, 5)

  element.readyState = 2
  cooldown.now = 10_000
  assert.equal(synchronizeVideo(element, 15, true, 10, pending, 5, 1, startup, cooldown), false)
  assert.equal(element.currentTime, 15)
  assert.equal(element.playbackRate, 1)
})

test('a stalled video seeks to unbuffered audio once per cooldown and still allows buffered corrections', () => {
  const element = video({readyState: 1, currentTime: 5})
  const cooldown = {now: 10_000}
  const sync = (time, elapsed, force = false) => synchronizeVideo(element, time, true, time - elapsed, force, elapsed, 1, undefined, cooldown)
  sync(15, 10)
  assert.equal(element.currentTime, 5)
  element.readyState = 2
  element.seeking = true
  sync(15, 0)
  assert.equal(element.currentTime, 5)

  element.seeking = false
  sync(15, 0)
  assert.equal(element.currentTime, 15)
  cooldown.now += 4000
  sync(19, 4)
  assert.equal(element.currentTime, 15)
  assert.equal(element.playbackRate, 1.18)
  cooldown.now += 500
  sync(19.5, 0.5)
  assert.equal(element.currentTime, 19.5)

  element.buffered = {length: 1, start: () => 19, end: () => 26}
  cooldown.now += 3000
  sync(22.5, 3)
  assert.equal(element.currentTime, 22.5)
  sync(50, 0, true)
  assert.equal(element.currentTime, 50)
})

test('an explicit seek during buffering is applied once the in-flight seek finishes', () => {
  const element = video({seeking: true})
  const pending = synchronizeVideo(element, 80, true, 10, false, 0.25)
  assert.equal(pending, true)
  assert.equal(element.currentTime, 10)
  element.seeking = false
  assert.equal(synchronizeVideo(element, 80.2, true, 80, pending, 0.2), false)
  assert.equal(element.currentTime, 80.2)
})

test('video follows audio at 2× without treating expected progress as a seek', () => {
  const element = video({currentTime: 12})
  synchronizeVideo(element, 12, true, 10, false, 1, 2)
  assert.equal(element.playbackRate, 2)
  assert.equal(element.currentTime, 12)
  synchronizeVideo(element, 20, true, 12, false, 0.25, 2)
  assert.equal(element.currentTime, 20)
})

test('the old car decoder retry requires buffered video, stationary frames and advancing audio', () => {
  const watch = createBufferedFrameWatch()
  const buffered = {length: 1, start: () => 0, end: () => 54}
  assert.equal(watch.stalled(buffered, 0.6, 8, 1, 0), false)
  assert.equal(watch.stalled(buffered, 0.6, 8, 1, 2500), false)
  assert.equal(watch.stalled(buffered, 1.7, 8, 3.5, 2750), true)
  watch.reset()
  assert.equal(watch.stalled(buffered, 1.7, 8, 4, 3000), false)
  assert.equal(watch.stalled(buffered, 5, 90, 6.5, 5500), false)
  assert.equal(watch.stalled(buffered, 60, 90, 60, 8000), false)
  assert.equal(watch.stalled(buffered, 1.7, undefined, 3, 10500), false)
})
