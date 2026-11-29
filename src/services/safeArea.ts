// User-tunable extra safe-area padding for odd-shaped screens (notches, punch
// holes, rounded corners). The value is additive on top of the platform inset:
// Android writes `--native-safe-*` from WindowInsets, HarmonyOS does the same
// from avoid areas, and iOS falls back to `env(safe-area-inset-*)` in CSS.
//
// `applySafeAreaTweak` only writes `--safe-tweak-*`; `styles/safe-area.css`
// composes the effective `--safe-area-*` variables, so the native writers do
// not need to know about this setting.

export const SAFE_AREA_LIMIT = 64
export const SAFE_AREA_STORAGE_KEY = 'bilimusic-safe-area-tweak'

export const safeAreaSides = ['top', 'right', 'bottom', 'left'] as const
export type SafeAreaSide = (typeof safeAreaSides)[number]
export type SafeAreaTweak = Record<SafeAreaSide, number>

export const zeroSafeAreaTweak = (): SafeAreaTweak => ({ top: 0, right: 0, bottom: 0, left: 0 })

/** Which arrow moves an edge inward (towards the content) on each side. */
const inwardKey: Record<SafeAreaSide, string> = {
  top: 'ArrowDown',
  right: 'ArrowLeft',
  bottom: 'ArrowUp',
  left: 'ArrowRight',
}

/**
 * Arrow-key step for an edge handle: the arrow pointing inward grows the
 * offset, the opposite one shrinks it, and the cross-axis arrows do nothing.
 * Shift multiplies the step by ten.
 */
export function safeAreaKeyDelta(side: SafeAreaSide, key: string, shift = false): number {
  const vertical = side === 'top' || side === 'bottom'
  if (!(vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']).includes(key)) return 0
  return (key === inwardKey[side] ? 1 : -1) * (shift ? 10 : 1)
}

export function clampSafeArea(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.min(SAFE_AREA_LIMIT, Math.max(0, Math.round(number)))
}

/** Accepts partial or malformed objects; every side falls back to 0. */
export function normalizeSafeAreaTweak(value: unknown): SafeAreaTweak {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const tweak = zeroSafeAreaTweak()
  for (const side of safeAreaSides) tweak[side] = clampSafeArea(source[side])
  return tweak
}

type ReadableStorage = Pick<Storage, 'getItem'>
type WritableStorage = Pick<Storage, 'setItem'>

export function readSafeAreaTweak(storage?: ReadableStorage): SafeAreaTweak {
  try {
    const store = storage ?? globalThis.localStorage
    const raw = store?.getItem(SAFE_AREA_STORAGE_KEY)
    return raw ? normalizeSafeAreaTweak(JSON.parse(raw)) : zeroSafeAreaTweak()
  } catch {
    return zeroSafeAreaTweak()
  }
}

export function writeSafeAreaTweak(tweak: SafeAreaTweak, storage?: WritableStorage): SafeAreaTweak {
  const normalized = normalizeSafeAreaTweak(tweak)
  try {
    const store = storage ?? globalThis.localStorage
    store?.setItem(SAFE_AREA_STORAGE_KEY, JSON.stringify(normalized))
  } catch {
    // Private mode or a full quota: keep the in-memory value, skip persistence.
  }
  return normalized
}

/** Writes the additive offsets consumed by styles/safe-area.css. */
export function applySafeAreaTweak(tweak: SafeAreaTweak, root: Pick<HTMLElement, 'style'> = document.documentElement): SafeAreaTweak {
  const normalized = normalizeSafeAreaTweak(tweak)
  for (const side of safeAreaSides) root.style.setProperty(`--safe-tweak-${side}`, `${normalized[side]}px`)
  return normalized
}
