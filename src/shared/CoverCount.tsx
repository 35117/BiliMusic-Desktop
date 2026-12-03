import {Layers} from './icons'

export function CoverCount({count, unit = '个分 P', single = false}: {readonly count?: number; readonly unit?: string; readonly single?: boolean}) {
  if (!count || !Number.isSafeInteger(count) || count < (single ? 1 : 2)) return null
  const label = `${count} ${unit}`
  return (
    <span className="cover-count" title={label} aria-label={label}>
      <Layers aria-hidden="true" />
      <span>{count}</span>
    </span>
  )
}
