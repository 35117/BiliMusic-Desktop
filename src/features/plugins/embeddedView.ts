import {invoke} from '@tauri-apps/api/core'
import {create} from 'zustand'

export type EmbeddedExtensionView = {
  view: string
  instance: string
  title: string
  focusOrigin: HTMLElement | null
}

export const useEmbeddedExtensionView = create<{current?: EmbeddedExtensionView}>(() => ({}))
let navigation = 0
let layoutRevision = 0
let retiringView: EmbeddedExtensionView | undefined

export function beginEmbeddedView() {
  const revision = ++navigation
  const focusOrigin = useEmbeddedExtensionView.getState().current?.focusOrigin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  return (view: Omit<EmbeddedExtensionView, 'focusOrigin'>) => {
    if (revision !== navigation) {
      void closeNativeView(view)
      return false
    }
    if (retiringView) {
      void closeNativeView(retiringView)
      retiringView = undefined
    }
    const previous = useEmbeddedExtensionView.getState().current
    useEmbeddedExtensionView.setState({current: {...view, focusOrigin}})
    if (previous) void closeNativeView(previous)
    return true
  }
}

export function closeNativeView({instance, view}: Pick<EmbeddedExtensionView, 'instance' | 'view'>) {
  return invoke('extension_close_view', {instance, view}).catch(() => undefined)
}

function restoreFocus(view: EmbeddedExtensionView) {
  requestAnimationFrame(() => {
    const origin = view.focusOrigin?.isConnected ? view.focusOrigin : view.focusOrigin?.id ? document.getElementById(view.focusOrigin.id) : null
    if (!useEmbeddedExtensionView.getState().current && origin && !origin.closest('[inert], [hidden]')) {
      origin.focus({preventScroll: true})
    }
  })
}

export function dismissEmbeddedView(focus = true, animate = false) {
  ++navigation
  if (retiringView) {
    void closeNativeView(retiringView)
    retiringView = undefined
  }
  const view = useEmbeddedExtensionView.getState().current
  if (!view) return
  const transition = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (transition) retiringView = view
  useEmbeddedExtensionView.setState({current: undefined})
  if (transition) {
    void layoutEmbeddedView(view, null, {motion: 'exit'})
      .catch(() => undefined)
      .finally(() => {
        if (retiringView !== view) return
        retiringView = undefined
        void closeNativeView(view)
      })
  } else void closeNativeView(view)
  if (focus) restoreFocus(view)
}

export function forgetEmbeddedView(instance: string, id?: string) {
  const current = useEmbeddedExtensionView.getState().current
  if (current?.instance !== instance || (id && current.view !== id)) return
  useEmbeddedExtensionView.setState({current: undefined})
  restoreFocus(current)
}

export function layoutEmbeddedView({instance, view}: EmbeddedExtensionView, bounds: {x: number; y: number; width: number; height: number} | null, {focus = false, motion, clipRight}: {focus?: boolean; motion?: 'exit'; clipRight?: number} = {}) {
  return invoke('extension_layout_view', {instance, view, layout: {bounds, focus, motion, clipRight, revision: ++layoutRevision}})
}

export function hideEmbeddedView(view: EmbeddedExtensionView) {
  if (retiringView !== view) void layoutEmbeddedView(view, null).catch(() => undefined)
}
