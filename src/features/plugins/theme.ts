import {THEME_ASSET_SLOTS, THEME_LIMITS, validateThemeDocument, validThemeAsset, type ThemeDocument, type ThemePalette} from '../../../packages/plugin-sdk/theme.mjs'

export type InstalledTheme = {id: string; document: unknown; assets: Record<string, string>}
export type ThemeCandidate = {plugin: string; version: string; theme: InstalledTheme}
export type ThemeDeclaration = {id: string; title: string; entry: string}
export type ExtensionThemeSelection = {plugin: string; themeId: string}
const bootSnapshotKey = 'bilimusic-extension-theme-boot'
export const EXTENSION_THEME_PREFERENCE_KEY = 'bilimusic-extension-theme'
export const DEFAULT_EXTENSION_THEME = 'default'
export const THEME_SELECTION_EVENT = 'bilimusic-extension-theme-selected'
type Mode = 'light' | 'dark'
type FontSlot = (typeof THEME_ASSET_SLOTS.fonts)[number]

const defaults = {
  light: {background: '#f2f5fa', surface: '#ffffff', surfaceRaised: '#edf2f8', textPrimary: '#233346', textMuted: '#5d7084', accent: '#087d91', danger: '#ba4334', warning: '#825d1e', success: '#29734f'},
  dark: {background: '#071019', surface: '#0b1721', surfaceRaised: '#10202c', textPrimary: '#e9f0f5', textMuted: '#a1afba', accent: '#51dbea', danger: '#ff7358', warning: '#e5b761', success: '#83d6a7'}
} as const

const variables: Record<keyof ThemePalette, string> = {
  background: '--base',
  surface: '--panel',
  surfaceRaised: '--panel-raised',
  textPrimary: '--ink',
  textMuted: '--muted',
  border: '--line',
  accent: '--cyan',
  accentForeground: '--extension-theme-accent-text',
  selection: '--extension-theme-selection',
  focus: '--extension-theme-focus',
  danger: '--extension-theme-danger',
  warning: '--extension-theme-warning',
  success: '--extension-theme-success'
}

function rgb(color: string) {
  return [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16))
}

function luminance(color: string) {
  const [red, green, blue] = rgb(color)
    .map(value => value / 255)
    .map(channel => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return red * 0.2126 + green * 0.7152 + blue * 0.0722
}

function opacity(color: string, alpha: number) {
  return `rgba(${rgb(color).join(', ')}, ${alpha})`
}

function contrast(a: string, b: string) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((left, right) => right - left)
  return (lighter + 0.05) / (darker + 0.05)
}

export function themePalette(palette: ThemePalette = {}, mode: Mode) {
  const fallback = defaults[mode]
  const surface = (key: 'background' | 'surface' | 'surfaceRaised') => {
    const input = palette[key]
    return input && (mode === 'dark' ? luminance(input) <= 0.12 : luminance(input) >= 0.62) ? input : fallback[key]
  }
  const background = surface('background')
  const panel = surface('surface')
  const raised = surface('surfaceRaised')
  const surfaces = [background, panel, raised]
  const monochrome = mode === 'dark' ? '#ffffff' : '#000000'
  const readable = (input: string | undefined, alternative: string, ratio: number) => [input, alternative, monochrome].find(candidate => candidate && surfaces.every(color => contrast(candidate, color) >= ratio)) ?? monochrome
  const textPrimary = readable(palette.textPrimary, fallback.textPrimary, 4.5)
  const accent = readable(palette.accent, fallback.accent, 4.5)
  const accentForeground = palette.accentForeground && contrast(palette.accentForeground, accent) >= 4.5 ? palette.accentForeground : contrast('#ffffff', accent) >= 4.5 ? '#ffffff' : '#000000'
  return {
    background,
    surface: panel,
    surfaceRaised: raised,
    textPrimary,
    accent,
    accentForeground,
    textMuted: readable(palette.textMuted, fallback.textMuted, 4.5),
    border: palette.border ?? opacity(textPrimary, 0.15),
    selection: palette.selection && contrast(textPrimary, palette.selection) >= 4.5 ? palette.selection : opacity(textPrimary, 0.1),
    focus: readable(palette.focus, accent, 3),
    danger: readable(palette.danger, fallback.danger, 4.5),
    warning: readable(palette.warning, fallback.warning, 4.5),
    success: readable(palette.success, fallback.success, 4.5)
  }
}

function paletteTokens(declaration: ThemeDocument, mode: Mode): Record<string, string> {
  const palette = themePalette(declaration[mode], mode)
  return {
    ...Object.fromEntries(Object.entries(palette).map(([name, value]) => [variables[name as keyof ThemePalette], value])),
    '--extension-theme-app-shade': opacity(palette.background, 0.82),
    '--extension-theme-player-shade': opacity(palette.surface, 0.84),
    '--extension-theme-lyrics-shade': opacity(palette.background, 0.88)
  }
}

function saveBootTheme(candidate?: ThemeCandidate, declaration?: ThemeDocument) {
  try {
    if (candidate && declaration) {
      localStorage.setItem(bootSnapshotKey, JSON.stringify({v: 1, plugin: candidate.plugin, themeId: candidate.theme.id, light: paletteTokens(declaration, 'light'), dark: paletteTokens(declaration, 'dark')}))
    } else {
      localStorage.removeItem(bootSnapshotKey)
    }
  } catch {
    // Theme application also works with storage disabled.
  }
}

export function selectExtensionTheme<T extends {plugin: string; theme: {id: string}}>(candidates: T[], preferred?: string, themeId?: string) {
  return candidates.find(candidate => candidate.plugin === preferred && candidate.theme.id === themeId) ?? candidates.find(candidate => candidate.plugin === preferred) ?? candidates[0]
}

export function themeDeclarations(input: ThemeDeclaration[] | undefined) {
  if (!Array.isArray(input)) return []
  return input.filter(theme => typeof theme?.id === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(theme.id) && typeof theme.title === 'string' && theme.title.length <= 120)
}

export function isPureTheme(manifest: {entry: string | null; contributes?: {themes?: ThemeDeclaration[]}}) {
  return manifest.entry === null && Object.keys(manifest.contributes ?? {}).length === 1 && Boolean(manifest.contributes?.themes?.length)
}

export function requestExtensionTheme(choice?: ExtensionThemeSelection) {
  window.dispatchEvent(new CustomEvent(THEME_SELECTION_EVENT, {detail: choice ?? {plugin: DEFAULT_EXTENSION_THEME, themeId: ''}}))
}

function decodeAsset(raw: unknown, maximum: number) {
  if (typeof raw !== 'string' || raw.length > Math.ceil(maximum / 3) * 4 || raw.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(raw)) return
  try {
    return Uint8Array.from(atob(raw), letter => letter.charCodeAt(0))
  } catch {
    return undefined
  }
}

export function createExtensionTheme(root: HTMLElement, document: Document) {
  const paletteKeys = new Set(Object.keys(paletteTokens({}, 'dark')))
  const properties = new Set<string>()
  const themeColor = (color: string) => document.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', color)
  const typefaces = new Map<FontSlot, FontFace>()
  let current = ''

  function set(name: string, value: string) {
    root.style.setProperty(name, value)
    properties.add(name)
  }

  function clear(preservePalette = false) {
    if (root.dataset.extensionTheme) for (const key of paletteKeys) properties.add(key)
    for (const property of properties) {
      if (preservePalette && paletteKeys.has(property)) continue
      root.style.removeProperty(property)
      properties.delete(property)
    }
    for (const face of typefaces.values()) document.fonts.delete(face)
    typefaces.clear()
    delete root.dataset.extensionThemeIcons
    delete root.dataset.extensionThemeBackgrounds
    delete root.dataset.extensionThemeFonts
    if (!preservePalette) {
      delete root.dataset.extensionTheme
      themeColor(root.dataset.theme === 'light' ? '#f4f6fa' : '#071019')
    }
    current = ''
  }

  function apply(candidate: ThemeCandidate | undefined, highContrast: boolean) {
    const mode = root.dataset.theme === 'light' ? 'light' : 'dark'
    const key = candidate ? `${candidate.plugin}:${candidate.version}:${candidate.theme.id}:${mode}:${highContrast}` : ''
    if (candidate && current === key) return false
    const hadTheme = Boolean(current || root.dataset.extensionTheme)
    if (!candidate) {
      clear()
      saveBootTheme()
      return hadTheme
    }
    const {theme} = candidate
    let declaration: ThemeDocument
    try {
      declaration = validateThemeDocument(theme.document)
    } catch {
      clear()
      saveBootTheme()
      return hadTheme
    }
    clear(!highContrast && root.dataset.extensionTheme === candidate.plugin)
    current = key
    saveBootTheme(candidate, declaration)
    if (highContrast) return true
    root.dataset.extensionTheme = candidate.plugin
    const palette = paletteTokens(declaration, mode)
    for (const [name, value] of Object.entries(palette)) set(name, value)
    themeColor(palette['--base'] ?? defaults[mode].background)
    applyAssets(theme, declaration)
    return true
  }

  function applyAssets(theme: InstalledTheme, declaration: ThemeDocument) {
    const loaded = {backgrounds: [] as string[], icons: [] as string[]}
    for (const kind of ['backgrounds', 'icons'] as const) {
      for (const [slot, path] of Object.entries(declaration[kind] ?? {})) {
        const base64 = theme.assets[path]
        if (validThemeAsset(kind, decodeAsset(base64, THEME_LIMITS[kind]))) {
          set(`--extension-theme-${kind}-${slot}`, `url("data:image/png;base64,${base64}")`)
          loaded[kind].push(slot)
        }
      }
    }
    if (loaded.icons.length) root.dataset.extensionThemeIcons = loaded.icons.join(' ')
    if (loaded.backgrounds.length) root.dataset.extensionThemeBackgrounds = loaded.backgrounds.join(' ')
    const resolvedFonts: string[] = []
    for (const slot of THEME_ASSET_SLOTS.fonts) {
      const path = declaration.fonts?.[slot]
      const bytes = path && decodeAsset(theme.assets[path], THEME_LIMITS.fonts)
      if (!validThemeAsset('fonts', bytes) || typeof FontFace === 'undefined') continue
      const family = `BiliMusicExtension-${slot}`
      try {
        const face = new FontFace(family, bytes)
        typefaces.set(slot, face)
        void face.load().then(
          () => {
            if (typefaces.get(slot) !== face) return
            document.fonts.add(face)
            set(`--extension-theme-font-${slot}`, `"${family}"`)
            resolvedFonts.push(slot)
            root.dataset.extensionThemeFonts = resolvedFonts.join(' ')
          },
          () => undefined
        )
      } catch {
        // Platform font validation can reject otherwise well-formed resources.
      }
    }
  }
  return {apply, clear}
}

export function extensionAppearance(root: HTMLElement) {
  const style = getComputedStyle(root)
  const aliases: Record<string, string> = {
    '--background': '--base',
    '--surface': '--panel',
    '--surface-raised': '--panel-raised',
    '--text': '--ink',
    '--muted': '--muted',
    '--line': '--line',
    '--accent': '--cyan',
    '--accent-foreground': '--extension-theme-accent-text',
    '--selection': '--extension-theme-selection',
    '--focus': '--extension-theme-focus',
    '--danger': '--extension-theme-danger',
    '--warning': '--extension-theme-warning',
    '--success': '--extension-theme-success'
  }
  return Object.fromEntries(
    Object.entries(aliases).flatMap(([key, property]) => {
      const value = style.getPropertyValue(property).trim()
      return value && value.length <= 128 ? [[key, value]] : []
    })
  )
}
