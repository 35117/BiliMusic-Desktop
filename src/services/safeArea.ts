// User-tunable safe-area padding for odd-shaped screens (notches, punch holes,
// rounded corners). The setting is expressed as the distance from the screen
// edge, but persisted as an offset on top of the platform inset: Android writes
// `--native-safe-*` from WindowInsets, HarmonyOS does the same from avoid
// areas, and iOS falls back to `env(safe-area-inset-*)` in CSS.
//
// `applySafeAreaTweak` only writes `--safe-tweak-*`; `styles/safe-area.css`
// composes the effective `--safe-area-*` variables, so the native writers do
// not need to know about this setting. A negative offset pulls the safe area
// towards the screen edge; the composed value never drops below zero.

export const SAFE_AREA_LIMIT = 64
/**
 * Lower bound for a stored offset. Reaching the screen edge needs an offset of
 * `-inset`; platform insets are well below this, while the bound still keeps a
 * corrupt value from moving the layout arbitrarily. The stylesheet floors the
 * composed value at zero, so the worst case is a safe area of 0.
 */
export const SAFE_AREA_MIN_OFFSET = -256
export const SAFE_AREA_STORAGE_KEY = 'bilimusic-safe-area-tweak'

export const safeAreaSides = ['top', 'right', 'bottom', 'left'] as const
export type SafeAreaSide = (typeof safeAreaSides)[number]
export type SafeAreaTweak = Record<SafeAreaSide, number>

export const zeroSafeAreaTweak = (): SafeAreaTweak => ({top: 0, right: 0, bottom: 0, left: 0})

/** Which arrow moves an edge inward (towards the content) on each side. */
const inwardKey: Record<SafeAreaSide, string> = {
  top: 'ArrowDown',
  right: 'ArrowLeft',
  bottom: 'ArrowUp',
  left: 'ArrowRight'
}

/**
 * Arrow-key step for an edge handle: the arrow pointing inward grows the
 * distance, the opposite one shrinks it, and the cross-axis arrows do nothing.
 * Shift multiplies the step by ten.
 */
export function safeAreaKeyDelta(side: SafeAreaSide, key: string, shift = false): number {
  const vertical = side === 'top' || side === 'bottom'
  if (!(vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']).includes(key)) return 0
  return (key === inwardKey[side] ? 1 : -1) * (shift ? 10 : 1)
}

/**
 * The persisted offset may be negative: pulling the safe area under the
 * platform inset is how the editor reaches the screen edge. The magnitude is
 * still bounded so a corrupt stored value cannot move the layout arbitrarily.
 */
export function clampSafeArea(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.min(SAFE_AREA_LIMIT, Math.max(SAFE_AREA_MIN_OFFSET, Math.round(number)))
}

/** Rounded, non-negative platform inset reported for one side. */
export function normalizeSafeAreaInset(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.round(number))
}

/** Distance from a screen edge for the current platform inset and offset. */
export function safeAreaDistance(inset: unknown, tweak: unknown): number {
  return Math.max(0, normalizeSafeAreaInset(inset) + clampSafeArea(tweak))
}

/**
 * The editor works in distances, not offsets: 0 puts the content on the screen
 * edge, `inset + SAFE_AREA_LIMIT` is the furthest the handle can go inward.
 */
export function clampSafeAreaDistance(value: unknown, inset: unknown): number {
  const baseline = normalizeSafeAreaInset(inset)
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return baseline
  return Math.min(baseline + SAFE_AREA_LIMIT, Math.max(0, Math.round(number)))
}

/** Offset that produces `value` from the screen edge for this inset. */
export function safeAreaTweakForDistance(value: unknown, inset: unknown): number {
  return clampSafeAreaDistance(value, inset) - normalizeSafeAreaInset(inset)
}

/** Accepts partial or malformed objects; every side falls back to 0. */
export function normalizeSafeAreaTweak(value: unknown): SafeAreaTweak {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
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

export function clearSafeAreaTweak(storage?: Pick<Storage, 'removeItem'>): void {
  try {
    const store = storage ?? globalThis.localStorage
    store?.removeItem(SAFE_AREA_STORAGE_KEY)
  } catch {
    // Storage may be unavailable in private mode.
  }
}

/**
 * Resolves the platform inset per side by measuring the same fallback
 * expression the stylesheet composes. Reading `--native-safe-*` directly is not
 * enough: iOS and browsers only have `env(safe-area-inset-*)`.
 */
export function readSafeAreaInsets(): SafeAreaTweak {
  const insets = zeroSafeAreaTweak()
  if (typeof document === 'undefined' || !document.body) return insets
  for (const side of safeAreaSides) {
    const probe = document.createElement('div')
    probe.style.cssText = `position:fixed;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-${side}:var(--native-safe-${side}, env(safe-area-inset-${side}, 0px))`
    document.body.append(probe)
    insets[side] = normalizeSafeAreaInset(Number.parseFloat(getComputedStyle(probe).getPropertyValue(`padding-${side}`)))
    probe.remove()
  }
  return insets
}

/** Writes the additive offsets consumed by styles/safe-area.css. */
export function applySafeAreaTweak(tweak: SafeAreaTweak, root: Pick<HTMLElement, 'style'> = document.documentElement): SafeAreaTweak {
  const normalized = normalizeSafeAreaTweak(tweak)
  for (const side of safeAreaSides) root.style.setProperty(`--safe-tweak-${side}`, `${normalized[side]}px`)
  return normalized
}
