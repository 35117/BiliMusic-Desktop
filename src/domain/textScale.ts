export const TEXT_SCALE_KEY = 'bilimusic-text-scale'
export const TEXT_SCALE_DEFAULT = 100
export const TEXT_SCALE_MIN = 50
export const TEXT_SCALE_SLIDER_MAX = 150
// Bound persisted values so malformed or extreme input cannot make the settings unusable.
export const TEXT_SCALE_MAX = 1000

export function parseTextScaleInput(raw: string): number | undefined {
  if (!raw.trim()) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value)) return undefined
  return Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, Math.round(value)))
}

export function parseTextScale(raw: string | null): number {
  return parseTextScaleInput(raw ?? '') ?? TEXT_SCALE_DEFAULT
}
