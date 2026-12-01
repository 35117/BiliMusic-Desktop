import type {ErrorCode, LyricsSearchMatch, MethodName, PermissionName, Platform, PluginManifest} from './sdk.mjs'

export {PluginError} from './sdk.mjs'
export {PLUGIN_VIEW_TARGETS} from './webview.mjs'
export const HOST_API_VERSION: 2
export const FILE_CHUNK_BYTES: number
export const PACKAGE_FORMAT: 'bmplugin/1'
export const DESKTOP_PLATFORMS: readonly Platform[]
export const PLUGIN_PLATFORMS: readonly Platform[]
export const ERROR_CODES: readonly ErrorCode[]
export const PERMISSIONS: readonly PermissionName[]
export const METHODS: Readonly<Record<MethodName, Readonly<{permission?: PermissionName; local: boolean; required: readonly ((value: unknown) => boolean)[]; optional: readonly ((value: unknown) => boolean)[]}>>>
export const EVENTS: Readonly<Record<string, PermissionName | undefined>>
export function validateArgs(method: string, args: unknown): void
export function validateManifest(manifest: unknown): PluginManifest
export function isPackagePath(path: unknown): path is string
export function manifestResources(manifest: PluginManifest): string[]

export function validateLyricsSearchResult(value: unknown): LyricsSearchMatch[]
