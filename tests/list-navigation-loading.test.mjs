import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {build} from 'esbuild'

const {outputFiles} = await build({
  stdin: {contents: "export * from './src/shared/useListMotion'; export * from './src/shared/navigationListMotion'; export * from './src/shared/ListSkeleton'", resolveDir: process.cwd()},
  bundle: true,
  write: false,
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime']
})

function load(react) {
  const module = {exports: {}}
  new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, name => (name === 'react' ? react : {jsx: (type, props) => ({type, props})}))
  return module.exports
}

for (const queued of [false, true]) {
  test(`leaving cancels the ${queued ? 'queued list reveal' : 'list reveal timer'} and re-entry displays cached rows immediately`, t => {
    let now = 0
    let active = true
    let committed
    let revision = 0
    const effects = []
    const frames = []
    const timers = new Map()
    const react = {
      createContext: () => ({}),
      useContext: () => active,
      useReducer: () => [revision, () => revision++],
      useRef: value => (committed ??= {current: value}),
      useLayoutEffect: fn => effects.push(fn),
      startTransition: fn => fn()
    }
    t.mock.method(performance, 'now', () => now)
    const priorWindow = globalThis.window
    const priorFrame = globalThis.requestAnimationFrame
    globalThis.window = {
      setTimeout: fn => {
        const token = Symbol()
        timers.set(token, fn)
        return token
      },
      clearTimeout: token => timers.delete(token)
    }
    globalThis.requestAnimationFrame = fn => frames.push(fn)
    t.after(() => {
      globalThis.window = priorWindow
      globalThis.requestAnimationFrame = priorFrame
    })

    const {useListDataDuringNavigation, holdListUpdates, ListSkeleton} = load(react)
    let cleanup
    const render = data => {
      const result = useListDataDuringNavigation(data, '收藏')
      cleanup?.()
      cleanup = effects.shift()()
      return result
    }
    const cached = ['收藏歌曲']
    assert.equal(render(undefined), undefined)
    now = 120
    assert.equal(render(cached), undefined)
    assert.equal(timers.size, 1)
    const release = holdListUpdates()
    if (queued) {
      for (const [token, callback] of timers) {
        timers.delete(token)
        callback()
      }
    }
    active = false
    assert.equal(render(cached), cached)
    assert.equal(ListSkeleton({label: '正在读取收藏'}), null)
    active = true
    assert.equal(render(cached), cached)
    release()
    while (frames.length) frames.shift()()
    assert.equal(revision, 0)
    assert.equal(timers.size, 0)
  })
}

test('a slow load fades in once and cancelling the page cancels the running animation', t => {
  let active = true
  let now = 0
  let cleanup
  let animations = 0
  let cancellations = 0
  const loadingSince = {current: undefined}
  const ref = {current: {closest: () => null, animate: () => (++animations, {cancel: () => cancellations++})}}
  t.mock.method(performance, 'now', () => now)
  const priorWindow = globalThis.window
  globalThis.window = {matchMedia: () => ({matches: false})}
  t.after(() => {
    globalThis.window = priorWindow
  })
  const {useListReveal} = load({
    createContext: () => ({}),
    useContext: () => active,
    useRef: () => loadingSince,
    useLayoutEffect: fn => {
      cleanup?.()
      cleanup = fn()
    }
  })
  useListReveal(ref, true, false)
  now = 150
  useListReveal(ref, false, true)
  assert.equal(animations, 1)
  active = false
  useListReveal(ref, false, true)
  assert.equal(cancellations, 1)
  active = true
  useListReveal(ref, false, true)
  assert.equal(animations, 1)
  useListReveal(ref, true, false)
  now = 400
  useListReveal(ref, false, true)
  assert.equal(animations, 2)
})

test('back previews omit skeletons and swipe placeholders have no exit animation', () => {
  const preview = readFileSync('src/app/stageBackPreview.ts', 'utf8')
  const css = readFileSync('src/styles/interaction-motion.css', 'utf8')
  assert.match(preview, /const excluded = '[^']*\.list-skeleton, \.swipe-pane-placeholder/)
  assert.match(css, /\.swipe-pane-placeholder\s*\{[^}]*visibility:hidden/)
  assert.doesNotMatch(css, /swipe-placeholder-out/)
})
