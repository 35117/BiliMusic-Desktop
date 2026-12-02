import {isTauri} from '@tauri-apps/api/core'
import {getCurrentWindow, type Window} from '@tauri-apps/api/window'
import {desktopPlatform, type DesktopPlatform, type WindowResizeDirection} from '../domain/windowChrome'
import {isMobile} from './platform'

/**
 * The title bar's drag area belongs to the desktop shell. macOS supplies
 * native buttons, while Tauri handles the custom controls on Windows and Linux.
 */
export const desktopChrome = !isMobile
export const desktopChromePlatform: DesktopPlatform = desktopPlatform(typeof navigator === 'undefined' ? '' : navigator.userAgent)
const nativeDesktop = isTauri() && !isMobile

function mainWindow(): Window | undefined {
  return nativeDesktop ? getCurrentWindow() : undefined
}

export function minimizeMainWindow(): Promise<void> {
  return mainWindow()?.minimize() ?? Promise.resolve()
}

export function toggleMaximizeMainWindow(): Promise<void> {
  return mainWindow()?.toggleMaximize() ?? Promise.resolve()
}

export function closeMainWindow(): Promise<void> {
  return mainWindow()?.close() ?? Promise.resolve()
}

/**
 * Starts a native resize drag from one of the window's edges or corners.
 * Windows keeps Tauri's undecorated shadow enabled for its visual styling, and
 * WRY only reserves a resize hit region at the top edge in that mode. The
 * transparent handles invoke this directly so all eight directions work.
 */
export function startResizeMainWindow(direction: WindowResizeDirection): Promise<void> {
  return mainWindow()?.startResizeDragging(direction) ?? Promise.resolve()
}

/**
 * Reports maximization after window resizes. The returned cleanup also drops
 * a listener that resolves after unmount, for example in mini-player mode.
 */
export function watchWindowExpanded(handler: (expanded: boolean) => void): () => void {
  const target = mainWindow()
  if (!target) {
    handler(false)
    return () => undefined
  }
  let active = true
  let unlisten: (() => void) | undefined
  const sync = () => {
    void target
      .isMaximized()
      .then(value => {
        if (active) handler(value)
      })
      .catch(() => undefined)
  }
  sync()
  void target
    .onResized(sync)
    .then(stop => {
      if (active) unlisten = stop
      else stop()
    })
    .catch(() => undefined)
  return () => {
    active = false
    unlisten?.()
    unlisten = undefined
  }
}
