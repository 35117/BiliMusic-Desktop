import assert from 'node:assert/strict'
import test, {after} from 'node:test'
import {createElement} from 'react'
import {loadComponent} from './helpers/component-bundle.mjs'
import {installDom, removeDom} from './helpers/jsdom.mjs'

const dom = installDom()
const {cleanup, fireEvent, render} = await import('@testing-library/react')
const {SeekRange} = await loadComponent('src/shared/SeekRange.tsx')
after(() => removeDom(dom))

function setup(t, {pointerType = 'touch', width = 200, height = 20} = {}) {
  t.after(cleanup)
  const seeks = []
  const previews = []
  const props = {duration: 100, value: 40, onSeek: value => seeks.push(value), onPreview: value => previews.push(value), 'aria-label': 'Playback progress'}
  const view = render(createElement(SeekRange, props))
  const range = view.getByRole('slider')
  range.getBoundingClientRect = () => ({left: 0, top: 0, width, height})
  range.setPointerCapture = () => {}
  const pointer = (type, clientX = 160, clientY = 10, pointerId = 1) => {
    const event = new dom.window.MouseEvent(type, {clientX, clientY, bubbles: true, cancelable: true})
    Object.defineProperties(event, {pointerType: {value: pointerType}, pointerId: {value: pointerId}})
    fireEvent(range, event)
  }
  return {range, pointer, seeks, previews, update: changes => view.rerender(createElement(SeekRange, {...props, ...changes}))}
}

test('touch press anchors the preview and subsequent movement scrubs relative to the original value', t => {
  const {range, pointer, seeks, previews, update} = setup(t)
  assert.equal(range.hasAttribute('data-scrubbing'), false)
  pointer('pointerdown')
  assert.equal(range.value, '40')
  assert.equal(range.hasAttribute('data-scrubbing'), true)
  assert.deepEqual(previews, [40])
  assert.deepEqual(seeks, [])
  update({value: 43})
  assert.equal(range.value, '40')
  pointer('pointermove', 165)
  assert.equal(range.value, '40.5')
  pointer('pointermove', 184)
  assert.equal(range.value, '50')
  for (const [x, value] of [
    [165, 40.5],
    [164, 40],
    [163, 39.5],
    [160, 38],
    [159, 37.5]
  ]) {
    pointer('pointermove', x)
    assert.equal(Number(range.value), value)
  }
  assert.deepEqual(seeks, [])
  pointer('pointerup', 159)
  assert.deepEqual(seeks, [37.5])
  assert.deepEqual(previews, [40, 40.5, 50, 40.5, 40, 39.5, 38, 37.5, undefined])
  assert.equal(range.hasAttribute('data-scrubbing'), false)
})

test('touch taps and motion within 4 px along the slider never seek', t => {
  const {range, pointer, seeks, previews} = setup(t)
  pointer('pointerdown')
  pointer('pointerup')
  pointer('pointerdown')
  pointer('pointermove', 156, 60)
  pointer('pointerup', 156, 60)
  assert.deepEqual(seeks, [])
  assert.deepEqual(previews, [40, undefined, 40, undefined])
  assert.equal(range.hasAttribute('data-scrubbing'), false)
})

for (const type of ['pointercancel', 'lostpointercapture']) {
  test(`${type} clears a moved touch preview without seeking`, t => {
    const {range, pointer, seeks, previews} = setup(t)
    pointer('pointerdown')
    pointer('pointermove', 184)
    pointer(type)
    pointer('pointerup', 184)
    assert.deepEqual(seeks, [])
    assert.deepEqual(previews, [40, 50, undefined])
    assert.equal(range.value, '40')
    assert.equal(range.hasAttribute('data-scrubbing'), false)
  })
}

test('a track change invalidates a touch drag before release', t => {
  const {range, pointer, seeks, update} = setup(t)
  pointer('pointerdown')
  pointer('pointermove', 184)
  update({trackKey: 'next', value: 0})
  assert.equal(range.value, '0')
  assert.equal(range.hasAttribute('data-scrubbing'), false)
  pointer('pointerup', 184)
  assert.deepEqual(seeks, [])
})

test('pen motion follows the vertical axis of the clockwise-rotated slider', t => {
  const {range, pointer, seeks} = setup(t, {pointerType: 'pen', width: 20, height: 200})
  pointer('pointerdown', 10, 120)
  pointer('pointermove', 90, 120)
  assert.equal(range.value, '40')
  pointer('pointermove', 10, 96)
  assert.equal(range.value, '30')
  for (const [y, value] of [
    [115, 39.5],
    [116, 40],
    [117, 40.5],
    [120, 42],
    [121, 42.5]
  ]) {
    pointer('pointermove', 10, y)
    assert.equal(Number(range.value), value)
  }
  pointer('pointerup', 10, 121)
  assert.deepEqual(seeks, [42.5])
})

test('mouse press previews the absolute coordinate and release commits it', t => {
  const {range, pointer, seeks} = setup(t, {pointerType: 'mouse'})
  pointer('pointerdown')
  assert.equal(range.value, '80')
  pointer('pointerup')
  assert.deepEqual(seeks, [80])
  pointer('pointerdown')
  pointer('pointermove', 120)
  assert.equal(range.value, '60')
  pointer('pointerup', 100)
  assert.deepEqual(seeks, [80, 50])
})
