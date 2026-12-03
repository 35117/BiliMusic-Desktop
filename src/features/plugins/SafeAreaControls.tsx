import {useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {GripHorizontal, GripVertical, RotateCcw} from '../../shared/icons'
import {isTopOverlay, lockAppForPortal} from '../../shared/overlayStack'
import {useOverlayDismiss} from '../../shared/useOverlayDismiss'
import {readSafeAreaInsets, SAFE_AREA_LIMIT, safeAreaDistance, safeAreaKeyDelta, safeAreaSides, safeAreaTweakForDistance, zeroSafeAreaTweak, type SafeAreaSide, type SafeAreaTweak} from '../../services/safeArea'
import {usePluginStore} from '../../services/pluginRegistry'
import {useDesktopExtensions} from './host'
import {activeSafeAreaContribution, editSafeArea, restoreSafeArea, savedSafeAreaTweak} from './safeAreaRuntime'
import './safe-area-controls.css'

const sideLabels: Record<SafeAreaSide, string> = {top: '上', right: '右', bottom: '下', left: '左'}
const inwardHint: Record<SafeAreaSide, string> = {top: '向下拖', right: '向左拖', bottom: '向上拖', left: '向右拖'}

/** Re-read the platform insets when the window changes (rotation, bars). */
function useSafeAreaInsets() {
  const [insets, setInsets] = useState<SafeAreaTweak>(readSafeAreaInsets)
  useLayoutEffect(() => {
    const measure = () => setInsets(readSafeAreaInsets())
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])
  return insets
}

export function SafeAreaControls({plugin}: Readonly<{plugin: string}>) {
  const snapshot = usePluginStore(state => state.snapshot)
  const contribution = useDesktopExtensions(state => activeSafeAreaContribution(plugin, state.extensions, snapshot))
  return contribution ? <SafeAreaControl key={plugin} plugin={plugin} title={contribution.title} /> : null
}

function SafeAreaControl({plugin, title}: Readonly<{plugin: string; title: string}>) {
  const [saved, setSaved] = useState(savedSafeAreaTweak)
  const [open, setOpen] = useState(false)
  const insets = useSafeAreaInsets()
  const summary = safeAreaSides.map(side => `${sideLabels[side]} ${safeAreaDistance(insets[side], saved[side])}`).join(' · ')
  return (
    <>
      <section className="plugin-section safe-area-entry">
        <h3>安全距离</h3>
        <p className="safe-area-summary">距屏幕边缘 {summary} px</p>
        <button className="ui-btn ui-btn-secondary" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          调整边缘距离
        </button>
      </section>
      {open && (
        <SafeAreaEditor
          plugin={plugin}
          title={title}
          initial={saved}
          onClose={() => setOpen(false)}
          onSave={next => {
            setSaved(next)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function SafeAreaEditor({plugin, title, initial, onClose, onSave}: {plugin: string; title: string; initial: SafeAreaTweak; onClose: () => void; onSave: (next: SafeAreaTweak) => void}) {
  const [tweak, setTweak] = useState(initial)
  const insets = useSafeAreaInsets()
  const tweakRef = useRef(initial)
  const layer = useRef<HTMLDivElement>(null)
  const drag = useRef<{side: SafeAreaSide; pointer: number; x: number; y: number; value: number} | null>(null)

  const update = (next: SafeAreaTweak) => {
    const applied = editSafeArea(plugin, next)
    if (!applied) return
    tweakRef.current = applied
    setTweak(applied)
  }
  const save = () => {
    const saved = editSafeArea(plugin, tweakRef.current, true)
    if (saved) onSave(saved)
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
      restoreSafeArea()
      unlock()
      if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({preventScroll: true})
    }
  }, [])

  // Handles edit the distance from the screen edge; the platform inset is the
  // baseline, so dragging outward past it reaches the edge (offset < 0).
  const distanceOf = (side: SafeAreaSide) => safeAreaDistance(insets[side], tweakRef.current[side])
  const setDistance = (side: SafeAreaSide, value: number) => {
    update({...tweakRef.current, [side]: safeAreaTweakForDistance(value, insets[side])})
  }
  const adjust = (side: SafeAreaSide, delta: number) => {
    setDistance(side, distanceOf(side) + delta)
  }

  const startDrag = (side: SafeAreaSide, event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus({preventScroll: true})
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {side, pointer: event.pointerId, x: event.clientX, y: event.clientY, value: distanceOf(side)}
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    const {side} = start
    const delta = side === 'top' ? event.clientY - start.y : side === 'bottom' ? start.y - event.clientY : side === 'left' ? event.clientX - start.x : start.x - event.clientX
    setDistance(side, start.value + delta)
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
      {safeAreaSides.map(side => {
        const distance = safeAreaDistance(insets[side], tweak[side])
        return (
          <div
            key={side}
            className={`safe-area-handle safe-area-handle-${side}`}
            data-safe-area-side={side}
            role="slider"
            tabIndex={0}
            aria-label={`${sideLabels[side]}边缘到屏幕的距离`}
            aria-orientation={side === 'top' || side === 'bottom' ? 'vertical' : 'horizontal'}
            aria-valuemin={0}
            aria-valuemax={Math.max(0, insets[side]) + SAFE_AREA_LIMIT}
            aria-valuenow={distance}
            aria-valuetext={`${distance} 像素，距屏幕边缘；${inwardHint[side]}增大`}
            onPointerDown={event => startDrag(side, event)}
            onPointerMove={moveDrag}
            onLostPointerCapture={endDrag}
            onKeyDown={event => keys(side, event)}
          >
            {side === 'top' || side === 'bottom' ? <GripHorizontal aria-hidden="true" /> : <GripVertical aria-hidden="true" />}
            <span>
              {sideLabels[side]} {distance}
            </span>
          </div>
        )
      })}
      <div className="safe-area-panel">
        <div className="safe-area-heading">
          <strong id="safe-area-title">{title}</strong>
          <small>拖动把手，设置内容到屏幕边缘的距离。重置回到系统安全区。</small>
        </div>
        <div className="safe-area-actions">
          <button className="ui-btn ui-btn-secondary" type="button" onClick={() => update(zeroSafeAreaTweak())}>
            <RotateCcw aria-hidden="true" />
            重置
          </button>
          <button className="ui-btn" type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="ui-btn ui-btn-primary" onClick={save}>
            完成
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
