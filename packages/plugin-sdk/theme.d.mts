export const THEME_TOKENS: readonly ['background', 'surface', 'surfaceRaised', 'textPrimary', 'textMuted', 'border', 'accent', 'accentForeground', 'selection', 'focus', 'danger', 'warning', 'success']
export const THEME_ASSET_SLOTS: Readonly<{
  fonts: readonly ['ui', 'lyrics', 'mono']
  icons: readonly ['play', 'pause', 'previous', 'next', 'queue']
  backgrounds: readonly ['app', 'player', 'lyrics']
}>
export type ThemeAssetKind = keyof typeof THEME_ASSET_SLOTS
export type ThemePalette = Partial<Record<typeof THEME_TOKENS[number], string>>
export type ThemeDocument = {light?: ThemePalette; dark?: ThemePalette} & {
  [K in ThemeAssetKind]?: Partial<Record<typeof THEME_ASSET_SLOTS[K][number], string>>
}
export const THEME_LIMITS: Readonly<Record<'document' | 'total' | ThemeAssetKind, number>>
export function validateThemeDocument(document: unknown): ThemeDocument
export function validThemeAsset(kind: ThemeAssetKind, bytes: unknown): bytes is Uint8Array

export const ICON_THEME_LIMIT: number
export type IconThemeOptions = {
  viewBox?: string
  mode?: 'fill' | 'stroke'
  strokeWidth?: number
  strokeLinecap?: 'butt' | 'round' | 'square'
  strokeLinejoin?: 'miter' | 'round' | 'bevel'
}
export type IconThemePaint = 'none' | 'currentColor' | `#${string}`
export type IconThemePath = string | {
  d: string
  fillRule?: 'nonzero' | 'evenodd'
  opacity?: number
  fill?: IconThemePaint
  darkFill?: IconThemePaint
  stroke?: IconThemePaint
  darkStroke?: IconThemePaint
  strokeWidth?: number
}
export type IconThemeShape = IconThemePath[] | (IconThemeOptions & {paths: IconThemePath[]; filled?: IconThemePath[]})
export type IconThemeDocument = {
  format: 'vector-v1'
  defaults?: IconThemeOptions
  icons: Record<string, IconThemeShape>
}
export function validateIconThemeDocument(document: unknown, byteLength?: number): IconThemeDocument

export const ICON_SLOTS = [
  'activity',
  'album',
  'arrow-down',
  'arrow-down-to-line',
  'arrow-down-up',
  'arrow-left',
  'arrow-right',
  'arrow-up',
  'arrow-up-circle',
  'arrow-up-down',
  'arrow-up-from-line',
  'arrow-up-right',
  'audio-lines',
  'bookmark',
  'bookmark-plus',
  'calendar-days',
  'captions',
  'chart-no-axes-column',
  'chart-no-axes-column-increasing',
  'check',
  'chevron-down',
  'chevron-left',
  'chevron-right',
  'chevron-up',
  'circle-alert',
  'circle-check',
  'clipboard-paste',
  'clock',
  'cloud',
  'columns2',
  'copy',
  'disc',
  'download',
  'expand',
  'external-link',
  'eye',
  'eye-off',
  'file-audio',
  'file-text',
  'filter',
  'flame',
  'folder',
  'folder-heart',
  'folder-input',
  'folder-open',
  'folder-pattern-1',
  'folder-pattern-2',
  'folder-pattern-3',
  'folder-pattern-4',
  'folder-pattern-5',
  'folder-pattern-6',
  'folder-pattern-7',
  'folder-pattern-8',
  'folder-output',
  'folder-plus',
  'folder-sync',
  'gauge',
  'globe',
  'grip-horizontal',
  'grip-vertical',
  'hard-drive',
  'headphones',
  'heart',
  'history',
  'home',
  'image',
  'image-plus',
  'info',
  'keyboard',
  'languages',
  'layers',
  'library',
  'link2',
  'list-checks',
  'list-music',
  'list-ordered',
  'list-plus',
  'list-tree',
  'list-video',
  'loader',
  'locate-fixed',
  'lock',
  'log-in',
  'log-out',
  'maximize',
  'menu',
  'message-circle',
  'message-square-plus',
  'message-square-text',
  'minimize',
  'minus',
  'monitor',
  'monitor-play',
  'moon',
  'more-horizontal',
  'more-vertical',
  'move',
  'music',
  'palette',
  'panel-bottom-close',
  'pause',
  'pencil',
  'picture-in-picture',
  'play',
  'plus',
  'power',
  'puzzle',
  'qr-code',
  'radio',
  'refresh',
  'repeat',
  'repeat-1',
  'rotate-ccw',
  'rotate-cw',
  'scan-search',
  'search',
  'search-x',
  'send',
  'settings',
  'settings2',
  'shapes',
  'share',
  'shield-check',
  'shuffle',
  'skip-back',
  'skip-forward',
  'sliders',
  'smartphone',
  'smile',
  'sparkles',
  'square',
  'square-check',
  'star',
  'sun',
  'theme-system',
  'timer',
  'trash',
  'triangle-alert',
  'tv',
  'tv-minimal-play',
  'type',
  'unlink2',
  'unlock',
  'user',
  'user-minus',
  'user-plus',
  'volume',
  'wand-sparkles',
  'waves',
  'x',
  'zap'
] as const

export type IconSlot = (typeof ICON_SLOTS)[number]
