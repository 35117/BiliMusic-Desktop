import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Crop, GripHorizontal, GripVertical, RotateCcw } from 'lucide-react'
import { isMobile } from '../../services/platform'
import {
  applySafeAreaTweak, clampSafeArea, readSafeAreaTweak, safeAreaKeyDelta, safeAreaSides, writeSafeAreaTweak,
  zeroSafeAreaTweak, type SafeAreaSide, type SafeAreaTweak,
} from '../../services/safeArea'
import './safe-area-settings.css'

const sideLabels: Record<SafeAreaSide, string> = { top: '上', right: '右', bottom: '下', left: '左' }
const inwardHint: Record<SafeAreaSide, string> = { top: '向下拖', right: '向左拖', bottom: '向上拖', left: '向右拖' }

/**
 * 异形屏适配：刘海、挖孔、圆角各自不同，系统上报的 avoid area 不一定符合
 * 个人偏好，所以允许在系统安全区之上再加一段用户偏移。设置只存增量，原生
 * 写入的 `--native-safe-*` 始终是设备真值，`styles/safe-area.css` 负责合成。
 */
export function SafeAreaSettings() {
  const [saved, setSaved] = useState<SafeAreaTweak>(() => readSafeAreaTweak())
  const [open, setOpen] = useState(false)
  if (!isMobile) return null
  const adjusted = safeAreaSides.some(side => saved[side] > 0)
  return <>
    <div className="settings-card safe-area-entry">
      <div className="settings-icon"><Crop/></div>
      <div><strong>异形屏适配</strong><small>{adjusted ? `上 ${saved.top} · 右 ${saved.right} · 下 ${saved.bottom} · 左 ${saved.left}` : '拖动边缘把手，避开刘海、挖孔和圆角'}</small></div>
      <button type="button" aria-haspopup="dialog" data-focus="safe-area-adjust" onClick={() => setOpen(true)}>调整</button>
    </div>
    {open && <SafeAreaEditor initial={saved} onClose={() => setOpen(false)} onSave={next => { setSaved(writeSafeAreaTweak(next)); setOpen(false) }}/>}
  </>
}

function SafeAreaEditor({ initial, onClose, onSave }: { initial: SafeAreaTweak; onClose: () => void; onSave: (next: SafeAreaTweak) => void }) {
  const [tweak, setTweak] = useState(initial)
  const [overlaps, setOverlaps] = useState<Record<SafeAreaSide, boolean>>({ top: false, right: false, bottom: false, left: false })
  const tweakRef = useRef(initial)
  const finished = useRef(false)
  const topHandle = useRef<HTMLDivElement>(null)
  const handleRefs = useRef<Partial<Record<SafeAreaSide, HTMLDivElement | null>>>({})
  const panelRef = useRef<HTMLDivElement>(null)

  const update = (next: SafeAreaTweak) => {
    const applied = applySafeAreaTweak(next)
    tweakRef.current = applied
    setTweak(applied)
  }
  const cancel = () => {
    finished.current = true
    applySafeAreaTweak(initial)
    onClose()
  }
  const save = () => {
    finished.current = true
    onSave(tweakRef.current)
  }

  useEffect(() => {
    applySafeAreaTweak(initial)
    topHandle.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); cancel() }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // Route change or an unmount we did not initiate: never leave an
      // unsaved value behind.
      if (!finished.current) applySafeAreaTweak(initial)
    }
    // Initial snapshot and cancel are stable for the lifetime of the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const adjust = (side: SafeAreaSide, delta: number) => {
    update({ ...tweakRef.current, [side]: clampSafeArea(tweakRef.current[side] + delta) })
  }

  const drag = (side: SafeAreaSide, event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const start = { x: event.clientX, y: event.clientY, value: tweakRef.current[side] }
    const forward = (clientX: number, clientY: number) => side === 'top' ? clientY - start.y
      : side === 'bottom' ? start.y - clientY
      : side === 'left' ? clientX - start.x
      : start.x - clientX
    const move = (moveEvent: PointerEvent) => update({ ...tweakRef.current, [side]: clampSafeArea(start.value + forward(moveEvent.clientX, moveEvent.clientY)) })
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  // The handles sit at the real edges, so on a phone the bottom one lands over
  // the panel. They still paint above it (the handle must stay draggable), and
  // an overlapping handle becomes translucent so the values and buttons stay
  // readable. Re-measure whenever an offset moves a handle or the layout does.
  useEffect(() => {
    const measure = () => {
      const panel = panelRef.current?.getBoundingClientRect()
      if (!panel) return
      const next = { top: false, right: false, bottom: false, left: false }
      for (const side of safeAreaSides) {
        const rect = handleRefs.current[side]?.getBoundingClientRect()
        if (!rect) continue
        next[side] = rect.left < panel.right && rect.right > panel.left && rect.top < panel.bottom && rect.bottom > panel.top
      }
      setOverlaps(current => safeAreaSides.every(side => current[side] === next[side]) ? current : next)
    }
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    if (observer && panelRef.current) observer.observe(panelRef.current)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [tweak])

  const keys = (side: SafeAreaSide, event: React.KeyboardEvent<HTMLDivElement>) => {
    const delta = safeAreaKeyDelta(side, event.key, event.shiftKey)
    if (!delta) return
    event.preventDefault()
    adjust(side, delta)
  }

  return createPortal(
    <div className="safe-area-editor" role="dialog" aria-modal="true" aria-labelledby="safe-area-title">
      <div className="safe-area-frame" aria-hidden="true"/>
      {safeAreaSides.map(side => <div
        key={side}
        ref={element => {
          handleRefs.current[side] = element
          if (side === 'top') topHandle.current = element
        }}
        className={`safe-area-handle safe-area-handle-${side}${overlaps[side] ? ' safe-area-handle-overlapping' : ''}`}
        data-safe-area-side={side}
        role="slider"
        tabIndex={0}
        aria-label={`${sideLabels[side]}边缘安全距离`}
        aria-orientation={side === 'top' || side === 'bottom' ? 'vertical' : 'horizontal'}
        aria-valuemin={0}
        aria-valuemax={64}
        aria-valuenow={tweak[side]}
        aria-valuetext={`${tweak[side]} 像素，${inwardHint[side]}增大`}
        onPointerDown={event => drag(side, event)}
        onKeyDown={event => keys(side, event)}
      >
        {side === 'top' || side === 'bottom' ? <GripHorizontal aria-hidden="true"/> : <GripVertical aria-hidden="true"/>}
        <span>{sideLabels[side]} {tweak[side]}</span>
      </div>)}
      <div className="safe-area-panel" ref={panelRef}>
        <div className="safe-area-heading">
          <strong id="safe-area-title">异形屏适配</strong>
          <small>在系统安全区之上再加一段距离，0 表示只跟随系统。</small>
        </div>
        <div className="safe-area-values" aria-live="polite">
          {safeAreaSides.map(side => <span key={side}>{sideLabels[side]}<b>{tweak[side]}</b>px</span>)}
        </div>
        <div className="safe-area-actions">
          <button type="button" onClick={() => update(zeroSafeAreaTweak())}><RotateCcw/>重置</button>
          <button type="button" onClick={cancel}>取消</button>
          <button type="button" className="primary" onClick={save}>完成</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
