import {useEffect, useRef, useState, type ComponentProps, type PointerEvent} from 'react'
import {progressAtPointerInRect, relativeProgressInRect} from '../domain/playbackProgress'
import {RangeControl} from './RangeControl'

type Props = Omit<ComponentProps<typeof RangeControl>, 'ref' | 'value' | 'onChange' | 'onPointerDown' | 'onPointerMove' | 'onPointerUp'> & {
  value: number
  duration: number
  trackKey?: string
  onSeek: (seconds: number) => void
  onPreview?: (seconds: number | undefined) => void
  onValueChange?: (seconds: number) => void
}

type Drag = {
  pointer: number
  key?: string
  value: number
  anchor?: {value: number; x: number; y: number; moved: boolean}
}

const touchSlop = 4

// Preview with the pointer; seek once on release. Playback updates cannot pull
// the thumb back during a drag, and a track change invalidates the old gesture.
export function SeekRange({value, duration, trackKey, onSeek, onPreview, onValueChange, ...props}: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<{key?: string; value: number}>()
  const latestKey = useRef(trackKey)
  latestKey.current = trackKey
  const drag = useRef<Drag | null>(null)
  useEffect(() => {
    const range = input.current
    if (!range) return
    const preventNativeDrag = (event: TouchEvent) => {
      // Chromium can apply its own touch seek after the pointer gesture commits.
      if (drag.current && event.cancelable) event.preventDefault()
    }
    range.addEventListener('touchstart', preventNativeDrag, {passive: false})
    return () => range.removeEventListener('touchstart', preventNativeDrag)
  }, [])
  const cancel = () => {
    drag.current = null
    setDraft(undefined)
    onPreview?.(undefined)
  }
  const cancelPointer = (event: PointerEvent<HTMLInputElement>) => {
    if (drag.current?.pointer === event.pointerId) cancel()
  }
  const preview = (current: Drag) => {
    setDraft({key: current.key, value: current.value})
    onPreview?.(current.value)
  }
  const move = (event: PointerEvent<HTMLInputElement>) => {
    const current = drag.current
    if (!current || current.pointer !== event.pointerId || current.key !== latestKey.current) return
    const rect = event.currentTarget.getBoundingClientRect()
    const {clientX: x, clientY: y} = event
    const anchor = current.anchor
    if (anchor) {
      const rotated = rect.height > rect.width
      if (!anchor.moved) {
        const delta = rotated ? y - anchor.y : x - anchor.x
        if (Math.abs(delta) <= touchSlop) return
        const offset = Math.sign(delta) * touchSlop
        if (rotated) anchor.y += offset
        else anchor.x += offset
        anchor.moved = true
      }
      current.value = relativeProgressInRect(anchor.value, anchor.x, anchor.y, x, y, rect, duration)
    } else {
      current.value = progressAtPointerInRect(x, y, rect, duration)
    }
    preview(current)
  }
  const activeDraft = draft?.key === trackKey ? draft : undefined
  return (
    <RangeControl
      {...props}
      ref={input}
      data-playback-space-range
      data-scrubbing={activeDraft ? '' : undefined}
      min={0}
      max={Math.max(1, duration)}
      step={props.step ?? 0.1}
      disabled={props.disabled || duration <= 0}
      value={activeDraft?.value ?? value}
      onPointerDown={event => {
        if (event.button !== 0 || !Number.isFinite(duration) || duration <= 0) return
        event.preventDefault()
        event.stopPropagation()
        if (drag.current) return
        event.currentTarget.focus({preventScroll: true})
        const startValue = Number.isFinite(value) ? Math.max(0, Math.min(value, duration)) : 0
        const anchor = event.pointerType === 'mouse' ? undefined : {value: startValue, x: event.clientX, y: event.clientY, moved: false}
        const current = {pointer: event.pointerId, key: trackKey, value: startValue, anchor}
        drag.current = current
        event.currentTarget.setPointerCapture(event.pointerId)
        if (anchor) preview(current)
        else move(event)
      }}
      onPointerMove={move}
      onPointerUp={event => {
        const target = drag.current
        if (target?.pointer !== event.pointerId) return
        if (!target.anchor) move(event)
        cancel()
        if (target.key === latestKey.current && (!target.anchor || target.anchor.moved)) onSeek(target.value)
      }}
      onPointerCancel={cancelPointer}
      onLostPointerCapture={cancelPointer}
      onChange={event => {
        if (!drag.current) (onValueChange ?? onSeek)(Number(event.target.value))
      }}
    />
  )
}
