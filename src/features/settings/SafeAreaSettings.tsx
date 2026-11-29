import {useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {Crop, GripHorizontal, GripVertical, RotateCcw} from 'lucide-react'
import {isMobile} from '../../services/platform'
import {isTopOverlay, lockAppForPortal} from '../../shared/overlayStack'
import {useOverlayDismiss} from '../../shared/useOverlayDismiss'
import {applySafeAreaTweak, clampSafeArea, readSafeAreaTweak, SAFE_AREA_LIMIT, safeAreaKeyDelta, safeAreaSides, writeSafeAreaTweak, zeroSafeAreaTweak, type SafeAreaSide, type SafeAreaTweak} from '../../services/safeArea'
import './safe-area-settings.css'

const sideLabels: Record<SafeAreaSide, string> = {top: '上', right: '右', bottom: '下', left: '左'}
const inwardHint: Record<SafeAreaSide, string> = {top: '向下拖', right: '向左拖', bottom: '向上拖', left: '向右拖'}

export function SafeAreaSettings() {
  const [saved, setSaved] = useState<SafeAreaTweak>(() => readSafeAreaTweak())
  const [open, setOpen] = useState(false)
  if (!isMobile) return null
  const adjusted = safeAreaSides.some(side => saved[side] > 0)
  return (
    <>
      <div className="settings-card safe-area-entry">
        <div className="settings-icon">
          <Crop />
        </div>
        <div>
          <strong>异形屏适配</strong>
          <small>{adjusted ? `上 ${saved.top} · 右 ${saved.right} · 下 ${saved.bottom} · 左 ${saved.left}` : '拖动边缘把手，避开刘海、挖孔和圆角'}</small>
        </div>
        <button type="button" aria-haspopup="dialog" data-focus="safe-area-adjust" onClick={() => setOpen(true)}>
          调整
        </button>
      </div>
      {open && (
        <SafeAreaEditor
          initial={saved}
          onClose={() => setOpen(false)}
          onSave={next => {
            setSaved(writeSafeAreaTweak(next))
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function SafeAreaEditor({initial, onClose, onSave}: {initial: SafeAreaTweak; onClose: () => void; onSave: (next: SafeAreaTweak) => void}) {
  const [tweak, setTweak] = useState(initial)
  const tweakRef = useRef(initial)
  const savedTweak = useRef(initial)
  const layer = useRef<HTMLDivElement>(null)
  const drag = useRef<{side: SafeAreaSide; pointer: number; x: number; y: number; value: number} | null>(null)

  const update = (next: SafeAreaTweak) => {
    const applied = applySafeAreaTweak(next)
    tweakRef.current = applied
    setTweak(applied)
  }
  const save = () => {
    savedTweak.current = tweakRef.current
    onSave(savedTweak.current)
  }

  useOverlayDismiss(layer, true, onClose, true)
  useLayoutEffect(() => {
    const editor = layer.current
    const previous = document.activeElement as HTMLElement | null
    const unlock = lockAppForPortal()
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !editor || !isTopOverlay(editor)) return
      const controls = Array.from(editor.querySelectorAll<HTMLElement>('[role="slider"], button:not(:disabled)'))
      const index = controls.indexOf(document.activeElement as HTMLElement)
      if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
        event.preventDefault()
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus()
      }
    }
    document.addEventListener('keydown', keepFocus, true)
    editor?.querySelector<HTMLElement>('[role="slider"]')?.focus({preventScroll: true})
    return () => {
      document.removeEventListener('keydown', keepFocus, true)
      applySafeAreaTweak(savedTweak.current)
      unlock()
      if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({preventScroll: true})
    }
  }, [])

  const adjust = (side: SafeAreaSide, delta: number) => {
    update({...tweakRef.current, [side]: clampSafeArea(tweakRef.current[side] + delta)})
  }

  const startDrag = (side: SafeAreaSide, event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus({preventScroll: true})
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {side, pointer: event.pointerId, x: event.clientX, y: event.clientY, value: tweakRef.current[side]}
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    const {side} = start
    const delta = side === 'top' ? event.clientY - start.y : side === 'bottom' ? start.y - event.clientY : side === 'left' ? event.clientX - start.x : start.x - event.clientX
    update({...tweakRef.current, [side]: clampSafeArea(start.value + delta)})
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) drag.current = null
  }

  const keys = (side: SafeAreaSide, event: React.KeyboardEvent<HTMLDivElement>) => {
    const delta = safeAreaKeyDelta(side, event.key, event.shiftKey)
    if (!delta) return
    event.preventDefault()
    adjust(side, delta)
  }

  return createPortal(
    <div ref={layer} className="safe-area-editor" role="dialog" aria-modal="true" aria-labelledby="safe-area-title">
      <div className="safe-area-frame" aria-hidden="true" />
      {safeAreaSides.map(side => (
        <div
          key={side}
          className={`safe-area-handle safe-area-handle-${side}`}
          data-safe-area-side={side}
          role="slider"
          tabIndex={0}
          aria-label={`${sideLabels[side]}边缘安全距离`}
          aria-orientation={side === 'top' || side === 'bottom' ? 'vertical' : 'horizontal'}
          aria-valuemin={0}
          aria-valuemax={SAFE_AREA_LIMIT}
          aria-valuenow={tweak[side]}
          aria-valuetext={`${tweak[side]} 像素，${inwardHint[side]}增大`}
          onPointerDown={event => startDrag(side, event)}
          onPointerMove={moveDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={event => keys(side, event)}
        >
          {side === 'top' || side === 'bottom' ? <GripHorizontal aria-hidden="true" /> : <GripVertical aria-hidden="true" />}
          <span>
            {sideLabels[side]} {tweak[side]}
          </span>
        </div>
      ))}
      <div className="safe-area-panel">
        <div className="safe-area-heading">
          <strong id="safe-area-title">异形屏适配</strong>
          <small>拖动把手，调整四周留白。</small>
        </div>
        <div className="safe-area-actions">
          <button type="button" onClick={() => update(zeroSafeAreaTweak())}>
            <RotateCcw />
            重置
          </button>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" onClick={save}>
            完成
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
