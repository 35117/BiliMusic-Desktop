import {useLayoutEffect, useRef, useSyncExternalStore, type RefObject} from 'react'
import {hasActiveOverlay, subscribeOverlayPresence} from '../../shared/overlayStack'
import {subscribeMediaQuery} from '../../shared/subscribeMediaQuery'
import {hideEmbeddedView, layoutEmbeddedView, type EmbeddedExtensionView} from './embeddedView'
import './embedded-view.css'

export function EmbeddedExtensionPage({
  view,
  blocked,
  sidePanel
}: Readonly<{
  view: EmbeddedExtensionView
  blocked: boolean
  sidePanel?: RefObject<HTMLElement | null>
}>) {
  const viewport = useRef<HTMLDivElement>(null)
  const overlayOpen = useSyncExternalStore(subscribeOverlayPresence, () => hasActiveOverlay(sidePanel?.current))
  const hidden = blocked || overlayOpen
  useLayoutEffect(() => () => hideEmbeddedView(view), [view])

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || hidden) {
      hideEmbeddedView(view)
      return
    }
    let frame = 0
    let last = ''
    let panelMoving = false
    let unsubscribeResolution: (() => void) | undefined
    const panel = sidePanel?.current
    const update = (focus = false) => {
      const rect = element.getBoundingClientRect()
      const panelLeft = panel?.getBoundingClientRect().left
      const scale = window.devicePixelRatio || 1
      const x = Math.ceil(rect.left * scale)
      const y = Math.ceil(rect.top * scale)
      const width = Math.floor(rect.right * scale) - x
      const height = Math.floor(rect.bottom * scale) - y
      const bounds = width > 0 && height > 0 ? {x, y, width, height} : null
      const clipRight = panelLeft !== undefined && panelLeft < rect.right ? Math.floor(panelLeft * scale) : undefined
      const signature = bounds ? [x, y, width, height, clipRight].join(',') : ''
      if (!focus && signature === last) return
      last = signature
      void layoutEmbeddedView(view, bounds, {focus, clipRight}).catch(() => undefined)
    }
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        update()
        if (panelMoving) schedule()
      })
    }
    const trackPanel = (event: TransitionEvent) => {
      if (event.target !== event.currentTarget || event.propertyName !== 'transform') return
      panelMoving = event.type === 'transitionrun'
      schedule()
    }
    const onResolution = () => {
      unsubscribeResolution?.()
      const resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      unsubscribeResolution = subscribeMediaQuery(resolution, onResolution)
      schedule()
    }
    const focus = () => update(true)
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    if (panel) {
      observer.observe(panel)
      panel.addEventListener('transitionrun', trackPanel)
      panel.addEventListener('transitionend', trackPanel)
      panel.addEventListener('transitioncancel', trackPanel)
    }
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    element.addEventListener('focus', focus)
    onResolution()
    update()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      unsubscribeResolution?.()
      panel?.removeEventListener('transitionrun', trackPanel)
      panel?.removeEventListener('transitionend', trackPanel)
      panel?.removeEventListener('transitioncancel', trackPanel)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      element.removeEventListener('focus', focus)
    }
  }, [view, hidden, sidePanel])

  return <div ref={viewport} className="stage-scroll embedded-extension-view" aria-label={view.title} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : 0} />
}
