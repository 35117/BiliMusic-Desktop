import type {Platform} from './sdk.mjs'

export const PLUGIN_VIEW_TARGETS: Readonly<Record<Platform, string>>
export function validMinimumWebView(requirements: unknown, platforms: readonly Platform[], permissions: readonly unknown[]): boolean
export function meetsWebViewMinimum(actual: string | undefined, minimum: string | undefined): boolean
