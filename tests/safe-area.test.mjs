import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const output = await build({ entryPoints: ['src/services/safeArea.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' })
const module = { exports: {} }
new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
const {
  SAFE_AREA_LIMIT, SAFE_AREA_STORAGE_KEY, applySafeAreaTweak, clampSafeArea,
  normalizeSafeAreaTweak, readSafeAreaTweak, safeAreaKeyDelta, writeSafeAreaTweak, zeroSafeAreaTweak,
} = module.exports

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, value) },
    dump: () => Object.fromEntries(values),
  }
}

test('clampSafeArea rounds and keeps the offset inside the supported range', () => {
  assert.equal(clampSafeArea(12.4), 12)
  assert.equal(clampSafeArea(12.6), 13)
  assert.equal(clampSafeArea(-8), 0)
  assert.equal(clampSafeArea(SAFE_AREA_LIMIT + 100), SAFE_AREA_LIMIT)
  assert.equal(clampSafeArea('18'), 18)
  assert.equal(clampSafeArea(Number.NaN), 0)
  assert.equal(clampSafeArea(Number.POSITIVE_INFINITY), 0)
  assert.equal(clampSafeArea(null), 0)
  assert.equal(clampSafeArea(undefined), 0)
})

test('normalizeSafeAreaTweak fills missing sides and drops unknown keys', () => {
  assert.deepEqual(normalizeSafeAreaTweak({ top: 24, left: -4 }), { top: 24, right: 0, bottom: 0, left: 0 })
  assert.deepEqual(normalizeSafeAreaTweak(null), zeroSafeAreaTweak())
  assert.deepEqual(normalizeSafeAreaTweak('nonsense'), zeroSafeAreaTweak())
  assert.deepEqual(normalizeSafeAreaTweak({ top: 999 }), { top: SAFE_AREA_LIMIT, right: 0, bottom: 0, left: 0 })
})

test('readSafeAreaTweak survives missing, corrupt or partial storage', () => {
  assert.deepEqual(readSafeAreaTweak(memoryStorage()), zeroSafeAreaTweak())
  assert.deepEqual(readSafeAreaTweak(memoryStorage({ [SAFE_AREA_STORAGE_KEY]: '{not json' })), zeroSafeAreaTweak())
  assert.deepEqual(
    readSafeAreaTweak(memoryStorage({ [SAFE_AREA_STORAGE_KEY]: JSON.stringify({ top: 30, bottom: 8 }) })),
    { top: 30, right: 0, bottom: 8, left: 0 },
  )
})

test('writeSafeAreaTweak persists a normalized value', () => {
  const storage = memoryStorage()
  const saved = writeSafeAreaTweak({ top: 30, right: -5, bottom: 200, left: 4 }, storage)
  assert.deepEqual(saved, { top: 30, right: 0, bottom: SAFE_AREA_LIMIT, left: 4 })
  assert.deepEqual(JSON.parse(storage.dump()[SAFE_AREA_STORAGE_KEY]), saved)
})

test('storage failures do not throw', () => {
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  assert.deepEqual(readSafeAreaTweak(broken), zeroSafeAreaTweak())
  assert.deepEqual(writeSafeAreaTweak({ top: 12 }, broken), { top: 12, right: 0, bottom: 0, left: 0 })
})

test('applySafeAreaTweak writes only the additive CSS variables', () => {
  const properties = new Map()
  const root = { style: { setProperty: (name, value) => properties.set(name, value) } }
  applySafeAreaTweak({ top: 18, right: 0, bottom: 6, left: 0 }, root)
  assert.deepEqual(Object.fromEntries(properties), {
    '--safe-tweak-top': '18px',
    '--safe-tweak-right': '0px',
    '--safe-tweak-bottom': '6px',
    '--safe-tweak-left': '0px',
  })
  // The native variables stay untouched so platform writers remain the source
  // of truth and a later inset update is not overwritten by this setting.
  assert.ok(![...properties.keys()].some(name => name.includes('native')))
})

test('arrow keys grow the offset when they point inward', () => {
  // top grows downwards, right grows leftwards, bottom upwards, left rightwards.
  assert.equal(safeAreaKeyDelta('top', 'ArrowDown'), 1)
  assert.equal(safeAreaKeyDelta('top', 'ArrowUp'), -1)
  assert.equal(safeAreaKeyDelta('right', 'ArrowLeft'), 1)
  assert.equal(safeAreaKeyDelta('right', 'ArrowRight'), -1)
  assert.equal(safeAreaKeyDelta('bottom', 'ArrowUp'), 1)
  assert.equal(safeAreaKeyDelta('bottom', 'ArrowDown'), -1)
  assert.equal(safeAreaKeyDelta('left', 'ArrowRight'), 1)
  assert.equal(safeAreaKeyDelta('left', 'ArrowLeft'), -1)
  assert.equal(safeAreaKeyDelta('top', 'ArrowDown', true), 10)
  assert.equal(safeAreaKeyDelta('left', 'ArrowLeft', true), -10)
  // Cross-axis keys and unrelated keys leave the value alone.
  assert.equal(safeAreaKeyDelta('top', 'ArrowLeft'), 0)
  assert.equal(safeAreaKeyDelta('right', 'ArrowDown'), 0)
  assert.equal(safeAreaKeyDelta('bottom', 'Enter'), 0)
})

test('the composed variables keep the platform inset and add the tweak', () => {
  const css = readFileSync(new URL('../src/styles/safe-area.css', import.meta.url), 'utf8')
  for (const side of ['top', 'right', 'bottom', 'left']) {
    assert.match(
      css,
      new RegExp(`--safe-area-${side}:\\s*calc\\(var\\(--native-safe-${side}, env\\(safe-area-inset-${side}, 0px\\)\\) \\+ var\\(--safe-tweak-${side}, 0px\\)\\)`),
      `styles/safe-area.css must compose ${side}`,
    )
  }
})

test('the car entry keeps native inset fallbacks in shared styles', () => {
  const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
  assert.doesNotMatch(source('large-screen/large-screen.css'), /var\(--safe-area-(?:top|right|bottom|left)\b/)
  for (const path of [
    'styles/components/layout.css',
    'styles/components/creators.css',
    'styles/components/import-matching.css',
    'styles/components/comments.css',
    'styles/media-features.css',
    'features/chapters/chapters.css',
    'features/comments/chapterEditor.css',
    'features/search/search-history.css',
  ]) {
    assert.doesNotMatch(source(path), /var\(--safe-area-(?:top|right|bottom|left)\)/, path)
  }
})
