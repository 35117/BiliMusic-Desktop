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
