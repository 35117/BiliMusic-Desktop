import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import ts from 'typescript'

async function sources(root, extensions) {
  const files = await readdir(root, {recursive: true})
  return Promise.all(files.filter(file => extensions.test(file)).map(async file => [join(root, file), await readFile(join(root, file), 'utf8')]))
}

test('all application selects use the shared primitive', async () => {
  for (const [path, text] of await sources('src', /\.(?:[cm]?[jt]sx?|html)$/)) {
    assert.doesNotMatch(text, /<select(?=[\s/>])/, path)
  }
})

const whiteExceptions = new Map([
  ['src/styles/global.css', ['.qr-login>svg|qr quiet zone']],
  ['src/styles/controls.css', ['.qr-frame|qr quiet zone']],
  ['src/styles/recommendations.css', ['.recommendation-qr-frame|qr quiet zone']],
  ['src/styles/components/imports.css', ['.bili-copy-switch>span|switch thumb']],
  ['src/styles/media-features.css', ['.auto-resume-switch > span::after|switch thumb', '.playback-setting-switch i|switch thumb']],
  ['src/large-screen/large-screen.css', ['.large-qr>svg|qr quiet zone']]
])

test('backgrounds are theme tokens except explicitly marked QR quiet zones and switch thumbs', async () => {
  for (const [path, text] of await sources('src', /\.css$/)) {
    const tokens = text.split(/([{};])/)
    let selector = ''
    for (let index = 0; index + 1 < tokens.length; index += 2) {
      const token = tokens[index].trim()
      if (tokens[index + 1] === '{') {
        selector = token.replace(/\/\*[\s\S]*?\*\//g, '').trim()
        continue
      }
      const colon = token.indexOf(':')
      if (colon < 0 || !['background', 'background-color', 'background-image'].includes(token.slice(0, colon).trim().toLowerCase())) continue
      const value = token.slice(colon + 1)
      const color = value.replace(/\/\*[\s\S]*?\*\//g, '')
      const whiteRgb = [...color.matchAll(/rgba?\(([^()]*)\)/gi)].some(([, channels]) => {
        const [r, g, b, alpha] = channels.trim().split(/[,/\s]+/)
        return r === '255' && g === '255' && b === '255' && [undefined, '1', '100%'].includes(alpha)
      })
      if (!whiteRgb && !/(?:#fff(?:fff)?(?:ff)?\b|\bwhite\b)/i.test(color)) continue
      const reason = value.match(/\/\* theme-white: (qr quiet zone|switch thumb) \*\//)?.[1]
      assert.ok(whiteExceptions.get(path)?.includes(`${selector}|${reason}`), `${path}: ${selector} uses a literal white background`)
    }
  }
})

test('the low-specificity global button reset keeps browser chrome off bare buttons', async () => {
  const text = await readFile('src/styles/global.css', 'utf8')
  const reset = text.match(/^:where\(button\)\s*\{([^}]+)\}/m)?.[1]
  assert.ok(reset)
  for (const declaration of ['-webkit-appearance: none', 'appearance: none', 'background: transparent', 'border: 0', 'font: inherit', 'color: inherit', 'cursor: pointer']) {
    assert.ok(
      reset.split(';').some(rule => rule.trim() === declaration),
      declaration
    )
  }
})

test('application glyphs import Lucide only through the shared icon layer', async () => {
  for (const [path, text] of await sources('src', /\.[cm]?[jt]sx?$/)) {
    if (path === join('src', 'shared', 'icons.tsx')) continue
    const imports = ts.preProcessFile(text, true, true).importedFiles
    assert.ok(!imports.some(({fileName}) => fileName === 'lucide-react' || fileName.startsWith('lucide-react/')), path)
  }
})

test('hand-drawn UI glyphs are theme fallbacks except for Bilibili profile badges', async () => {
  const fallbacks = new Map([
    [join('src', 'features', 'collections', 'CreatorFolderArtwork.tsx'), 'folderPatterns[index].slot'],
    [join('src', 'shared', 'ThemeSystemIcon.tsx'), '"theme-system"']
  ])
  for (const [path, text] of await sources('src', /\.tsx?$/)) {
    if (path === join('src', 'shared', 'icons.tsx') || path === join('src', 'features', 'account', 'ProfileBadges.tsx')) continue
    const hasSvg = /<svg\b/i.test(text)
    if (fallbacks.has(path)) assert.ok(hasSvg && text.includes('<AppIcon name=') && text.includes(fallbacks.get(path)), path)
    else assert.ok(!hasSvg, path)
  }
})
