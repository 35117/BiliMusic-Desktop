import assert from 'node:assert/strict'
import {globSync, readFileSync} from 'node:fs'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {transformSync} from 'esbuild'

const read = file => readFileSync(file, 'utf8')
const domain = transformSync(read('src/domain/textScale.ts'), {loader: 'ts', format: 'esm'}).code
const {parseTextScale, parseTextScaleInput} = await import(`data:text/javascript;base64,${Buffer.from(domain).toString('base64')}`)
const examples = [
  [null, 100],
  ['', 100],
  ['  ', 100],
  ['oops', 100],
  ['1e', 100],
  ['Infinity', 100],
  ['-30', 50],
  ['49.4', 50],
  ['50', 50],
  ['80', 80],
  ['149.6', 150],
  ['151', 151],
  [' 240 ', 240],
  ['5000', 1000]
]

test('text scale normalizes stored percentages and distinguishes empty input', () => {
  for (const [stored, expected] of examples) assert.equal(parseTextScale(stored), expected, String(stored))
  assert.equal(parseTextScaleInput(''), undefined)
  assert.equal(parseTextScaleInput('1e'), undefined)
  assert.equal(parseTextScaleInput('49'), 50)
  assert.equal(parseTextScaleInput('200'), 200)
})

test('both first-paint scripts agree with the domain parser and tolerate blocked storage', () => {
  const standard = read('index.html')
  const large = read('large-screen.html')
  const boot = read('public/boot.js')
  const inline = /<script>([^<]*--text-scale[^<]*)<\/script>/.exec(large)
  assert.ok(inline)
  assert.ok(inline.index < large.indexOf('<body>'))
  assert.ok(standard.includes('src="/boot.js"'))
  assert.ok(standard.indexOf('src="/boot.js"') < standard.indexOf('<body>'))

  for (const source of [boot, inline[1]]) {
    for (const [stored, expected] of [...examples, [undefined, undefined]]) {
      const properties = new Map()
      runInNewContext(source, {
        localStorage: {
          getItem(key) {
            if (stored === undefined) throw new Error('Storage blocked')
            return key === 'bilimusic-text-scale' ? stored : null
          }
        },
        document: {
          addEventListener() {},
          documentElement: {dataset: {}, style: {setProperty: (name, value) => properties.set(name, value)}}
        }
      })
      assert.equal(properties.get('--text-scale'), expected === undefined ? undefined : String(expected / 100), String(stored))
    }
  }
})

const typography = [...globSync('src/**/*.css')].map(file => [file, read(file).replace(/\/\*[\s\S]*?\*\//g, '')])
const independentMedia = /\.(?:lyrics-scroll|lyric-secondary|floating-lyric-line|floating-settings-preview|large-lyric-line|large-lyric-secondary)\b/
const sizeToken = /^var\(--(?:text-[\w-]+|plugin-(?:title|heading|meta|body))\)$/
const inheritedSize = /^(?:inherit|0|[\d.]+em)$/
const carRootSize = /^calc\((?:16|22)px \* var\(--large-scale\)\)$/

function validateTypographyRule(selector, body) {
  const offenders = []
  for (const declaration of body.split(';')) {
    const [property, raw] = declaration.split(':', 2).map(value => value.trim())
    if (!raw) continue
    if ((property === 'font' || property === 'line-height') && raw.includes('px')) offenders.push('fixed font size or line height')
    if (property !== 'font-size') continue
    const size = raw.endsWith('!important') ? raw.slice(0, -10).trimEnd() : raw
    if (independentMedia.test(selector)) {
      if (size.includes('--text-')) offenders.push('scaled media text')
    } else if (!(sizeToken.test(size) || inheritedSize.test(size) || carRootSize.test(size) || (size.startsWith('clamp(') && size.includes('var(--text-')))) {
      offenders.push(`unscaled font-size ${size}`)
    }
  }
  return offenders
}

test('UI font sizes use existing typography tokens and media text stays independent', () => {
  const root = read('src/styles/global.css')
  const declared = new Set([...root.matchAll(/(--text-[\w-]+):/g)].map(match => match[1]))
  assert.match(root, /--text-scale: 1;/)
  assert.match(root, /--text-16: calc\(16px \* var\(--text-multiplier, 1\) \* var\(--text-scale, 1\)\);/)
  assert.match(read('src/large-screen/large-screen.css'), /--text-multiplier:\s*var\(--large-scale\)/)
  const offenders = []
  for (const [file, source] of typography) {
    for (const [, token] of source.matchAll(/var\((--text-[\w-]+)[,)]/g)) {
      if (!declared.has(token)) offenders.push(`${file}: undefined ${token}`)
    }
    for (const block of source.split('}')) {
      const [selector, body] = block.split('{').slice(-2)
      if (!body) continue
      for (const issue of validateTypographyRule(selector, body)) offenders.push(`${file}: ${issue} in ${selector.trim()}`)
    }
  }
  assert.deepEqual(offenders, [])
})
