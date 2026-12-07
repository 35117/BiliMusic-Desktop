#!/usr/bin/env node
// Static CSS feature check against the browser targets pinned in vite.config.ts.
//
//   node scripts/css-compat.mjs              # fail on features beyond the baseline
//   node scripts/css-compat.mjs --update     # rewrite the baseline from the tree
//   node scripts/css-compat.mjs --json       # machine-readable result
//
// Targets, matching the build targets:
//   chrome66  car edition WebView (large-screen.html)
//   chrome91  Android WebView (standard edition)
//   chrome105 Windows WebView2 (standard edition)
//   safari13  Apple WebKit lower bound (standard edition)
//
// A CSS file only needs the targets of the editions that can load it. The
// reachability graph walks the TypeScript imports from both entry points plus
// CSS `@import`, so a stylesheet shared by the car edition is checked against
// chrome66 while a desktop-only stylesheet is not.
//
// Two sources feed the report:
//   * doiuse/caniuse catches most legacy features (gap in flexbox, clamp(),
//     :has(), dvh, backdrop-filter, env(), …).
//   * A small supplement covers features caniuse either marks "partial" or has
//     no entry for, e.g. color-mix(), aspect-ratio, @layer, scrollbar-width.
//
// Existing violations live in scripts/css-compat-baseline.json (generated, per
// file/target/feature counts). Counts above the baseline fail; counts below it
// are reported as stale so `--update` can prune them. Deliberately ignored
// features are listed in IGNORED_FEATURES with the reason.
import {globSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import postcss from 'postcss'
import DoIUse from 'doiuse/lib/DoIUse.js'
import ts from 'typescript'

const root = fileURLToPath(new URL('..', import.meta.url))
const baselinePath = resolve(root, 'scripts/css-compat-baseline.json')
const args = new Set(process.argv.slice(2))
const update = args.has('--update')
const json = args.has('--json')

const TARGETS = {
  chrome66: {browsers: ['chrome 66'], chrome: 66, safari: 0, label: '车机 WebView'},
  chrome91: {browsers: ['chrome 91'], chrome: 91, safari: 0, label: 'Android WebView'},
  chrome105: {browsers: ['chrome 105'], chrome: 105, safari: 0, label: 'Windows WebView2'},
  safari13: {browsers: ['safari 13'], chrome: 0, safari: 13, label: 'Apple WebKit 下限'}
}

// Features whose caniuse entry says "partial" but which are genuinely missing
// from the target engine and change layout or visibility.
const KEEP_PARTIAL = new Set(['css-matches-pseudo', 'css-logical-props'])

// Progressive enhancements: the old engine ignores them and the existing
// rendering stays correct, so new usage must not fail CI.
const IGNORED_FEATURES = new Map([
  ['prefers-reduced-motion', '媒体查询在旧内核中不匹配，动画保持原样'],
  ['css-focus-visible', '只影响焦点样式，属于渐进增强'],
  ['extended-system-fonts', '只是字体回退提示']
])

// doiuse/caniuse gaps and entries reported as "partial" that are real breaks.
// `chrome`/`safari` are the first supporting major versions.
const SUPPLEMENTS = [
  {feature: 'css-color-mix', chrome: 111, safari: 16.2, value: /(^|[^\w-])color-mix\(/i},
  {feature: 'css-aspect-ratio', chrome: 88, safari: 15, prop: /^aspect-ratio$/},
  {feature: 'css-scrollbar-width', chrome: 121, safari: Infinity, prop: /^scrollbar-(width|color)$/},
  {feature: 'css-text-wrap', chrome: 114, safari: 17.5, prop: /^text-wrap$/},
  {feature: 'css-content-visibility', chrome: 85, safari: 18, prop: /^content-visibility$/},
  {feature: 'css-accent-color', chrome: 93, safari: 15.4, prop: /^accent-color$/},
  {feature: 'css-color-scheme', chrome: 81, safari: 13, prop: /^color-scheme$/},
  {feature: 'css-subgrid', chrome: 117, safari: 16, value: /(^|[^\w-])subgrid\b/},
  {feature: 'css-overflow-clip', chrome: 90, safari: 16, prop: /^overflow(-[xy])?$/, value: /\bclip\b/},
  {
    feature: 'css-unprefixed-mask',
    chrome: 120,
    safari: 15.4,
    prop: /^mask(-(image|size|position|repeat|mode|type|composite|clip|origin|border))?$/
  },
  {
    feature: 'css-text-decoration-thickness',
    chrome: 87,
    safari: 12.1,
    prop: /^(text-decoration-thickness|text-underline-offset)$/
  },
  {feature: 'css-at-layer', chrome: 99, safari: 15.4, atRule: /^layer$/},
  {feature: 'css-at-container', chrome: 105, safari: 16, atRule: /^container$/},
  {feature: 'css-at-property', chrome: 85, safari: 16.4, atRule: /^property$/},
  {feature: 'css-at-scope', chrome: 118, safari: 17.4, atRule: /^scope$/},
  {feature: 'css-at-starting-style', chrome: 117, safari: 17.5, atRule: /^starting-style$/},
  {feature: 'css-nesting', chrome: 120, safari: 17.2, selector: /&/},
  {feature: 'css-where', chrome: 88, safari: 14, selector: /:where\(/}
]

const ENTRIES = {standard: 'src/main.tsx', car: 'src/large-screen/main.tsx'}
const CSS_IMPORT_RE = /^(?:url\()?['"]([^'"]+)['"]/

function posix(path) {
  return path.split('\\').join('/')
}

function importSpecifiers(file) {
  const source = readFileSync(file, 'utf8')
  if (!file.endsWith('.css')) {
    return ts.preProcessFile(source, true, true).importedFiles.map(entry => entry.fileName)
  }
  const imports = []
  postcss.parse(source).walkAtRules('import', ({params}) => {
    const specifier = CSS_IMPORT_RE.exec(params)?.[1]
    if (specifier) imports.push(specifier)
  })
  return imports
}

function walk(known, entry) {
  const seen = new Set()
  const stack = [resolve(root, entry)]
  while (stack.length) {
    const file = stack.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const specifier of importSpecifiers(file)) {
      if (!specifier.startsWith('.')) continue
      const base = resolve(dirname(file), specifier)
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.css`, `${base}.js`, resolve(base, 'index.ts'), resolve(base, 'index.tsx'), resolve(base, 'index.css')]
      const found = candidates.find(candidate => known.has(candidate))
      if (found) stack.push(found)
    }
  }
  return new Set([...seen].filter(file => file.endsWith('.css')).map(file => posix(relative(root, file))))
}

const sources = globSync('src/**/*.{css,ts,tsx,js,jsx,mjs}', {cwd: root})
const known = new Set(sources.map(file => resolve(root, file)))
const allCss = sources
  .filter(file => file.endsWith('.css'))
  .map(posix)
  .sort()
const standardCss = walk(known, ENTRIES.standard)
const carCss = walk(known, ENTRIES.car)

function targetsFor(file) {
  const inStandard = standardCss.has(file)
  const inCar = carCss.has(file)
  const standard = ['chrome91', 'chrome105', 'safari13']
  if (inCar && !inStandard) return ['chrome66']
  if (inStandard && !inCar) return standard
  return ['chrome66', ...standard]
}

function supplementHits(source) {
  const hits = []
  const css = postcss.parse(source)
  const add = (rule, node, text) => {
    hits.push({feature: rule.feature, line: node.source.start.line, text})
  }
  css.walkDecls(node => {
    for (const rule of SUPPLEMENTS) {
      if (!rule.prop && !rule.value) continue
      if (rule.prop && !rule.prop.test(node.prop)) continue
      if (rule.value && !rule.value.test(node.value)) continue
      add(rule, node, `${node.prop}: ${node.value}`)
    }
  })
  css.walkAtRules(node => {
    for (const rule of SUPPLEMENTS) {
      if (rule.atRule?.test(node.name)) add(rule, node, `@${node.name}`)
    }
  })
  css.walkRules(node => {
    for (const rule of SUPPLEMENTS) {
      if (rule.selector?.test(node.selector)) add(rule, node, node.selector.slice(0, 120))
    }
  })
  return hits
}

// Declarations inside an @supports guard that the target cannot satisfy never
// apply. Match the positive feature queries used for typography and theme
// fallbacks, keeping unguarded uses visible to the baseline check.
function guardedRanges(source, target) {
  const ranges = []
  const clampSupported = target.chrome ? target.chrome >= 79 : target.safari >= 13.1
  const mixSupported = target.chrome ? target.chrome >= 111 : target.safari >= 16.2
  postcss.parse(source).walkAtRules('supports', rule => {
    const clamp = /^\(\s*font-size:\s*clamp\([^()]+\)\s*\)$/i.test(rule.params)
    const mix = /^\(\s*color:\s*color-mix\(in srgb,\s*(?:white|#fff),\s*(?:black|#000)\)\s*\)$/i.test(rule.params)
    if ((clamp && !clampSupported) || (mix && !mixSupported)) ranges.push([rule.source.start.line, rule.source.end.line])
  })
  return ranges
}

async function scanFile(file, targetName) {
  const source = readFileSync(resolve(root, file), 'utf8')
  const target = TARGETS[targetName]
  const guarded = guardedRanges(source, target)
  const active = hit => !guarded.some(([start, end]) => hit.line >= start && hit.line <= end)
  const hits = []
  const plugin = new DoIUse({
    browsers: target.browsers,
    onFeatureUsage(usage) {
      if (IGNORED_FEATURES.has(usage.feature)) return
      if (usage.message.includes('only partially supported') && !KEEP_PARTIAL.has(usage.feature)) return
      hits.push({
        feature: usage.feature,
        line: usage.usage.source.start.line,
        text: usage.usage.toString()
      })
    }
  })
  await postcss([plugin]).process(source, {from: resolve(root, file)})
  for (const hit of supplementHits(source)) {
    const rule = SUPPLEMENTS.find(candidate => candidate.feature === hit.feature)
    const tooNew = target.chrome ? rule.chrome > target.chrome : rule.safari > target.safari
    if (tooNew) hits.push(hit)
  }
  return hits.filter(active)
}

const files = {}
const stale = []

for (const file of allCss) {
  for (const targetName of targetsFor(file)) {
    let hits
    try {
      hits = await scanFile(file, targetName)
    } catch (error) {
      console.error(`无法解析 ${file}: ${error.message}`)
      process.exit(1)
    }
    if (!hits.length) continue
    const counts = new Map()
    const examples = new Map()
    for (const hit of hits) {
      counts.set(hit.feature, (counts.get(hit.feature) ?? 0) + 1)
      if (!examples.has(hit.feature)) examples.set(hit.feature, [])
      examples.get(hit.feature).push({line: hit.line, text: hit.text})
    }
    files[file] ??= {}
    files[file][targetName] ??= {}
    for (const feature of [...counts.keys()].sort()) {
      files[file][targetName][feature] = {count: counts.get(feature), examples: examples.get(feature)}
    }
  }
}

let baseline = {version: 1, files: {}}
try {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
const added = []

for (const [file, targets] of Object.entries(files)) {
  for (const [targetName, features] of Object.entries(targets)) {
    for (const [feature, {count, examples}] of Object.entries(features)) {
      const expected = baseline.files?.[file]?.[targetName]?.[feature]?.count ?? 0
      if (count > expected) added.push({file, target: targetName, feature, count, expected, examples})
    }
  }
}

for (const [file, targets] of Object.entries(baseline.files ?? {})) {
  for (const [targetName, features] of Object.entries(targets)) {
    for (const [feature, entry] of Object.entries(features)) {
      const current = files[file]?.[targetName]?.[feature]?.count ?? 0
      if (current < entry.count) stale.push({file, target: targetName, feature, current, expected: entry.count})
    }
  }
}

if (json) {
  console.log(JSON.stringify({added, stale, scanned: allCss.length}, null, 2))
  process.exit(added.length ? 1 : 0)
}

if (added.length && !update) {
  console.error(`CSS 兼容性检查失败：${added.length} 个新增不兼容用法\n`)
  for (const item of added) {
    console.error(`${item.file} · ${item.target} · ${item.feature} · ${item.count - item.expected} 处新增`)
    for (const example of item.examples.slice(item.expected, item.expected + 3)) {
      console.error(`  ${item.file}:${example.line}  ${example.text}`)
    }
  }
  console.error('\n如果确认可以接受，运行 node scripts/css-compat.mjs --update 更新基线。')
} else if (!update) {
  console.log(`CSS 兼容性检查通过（${allCss.length} 个文件，4 个目标）`)
}

if (stale.length) {
  console.log(`\n基线中有 ${stale.length} 项已不再出现，运行 node scripts/css-compat.mjs --update 清理。`)
}

if (update) {
  const generated = {version: 1, files: {}}
  for (const file of Object.keys(files).sort()) {
    generated.files[file] = {}
    for (const targetName of Object.keys(files[file]).sort()) {
      generated.files[file][targetName] = {}
      for (const feature of Object.keys(files[file][targetName]).sort()) {
        generated.files[file][targetName][feature] = {count: files[file][targetName][feature].count}
      }
    }
  }
  writeFileSync(baselinePath, `${JSON.stringify(generated, null, 2)}\n`)
  console.log(`已写入 ${posix(relative(root, baselinePath))}`)
  process.exit(0)
}

if (added.length) process.exit(1)
