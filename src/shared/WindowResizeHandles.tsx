import type {WindowResizeDirection} from '../domain/windowChrome'
import {desktopChromePlatform, startResizeMainWindow} from '../services/desktopWindow'

/**
 * Transparent resize handles for the frameless Windows window. Tauri keeps a
 * native resize hit only at the top edge when decorations are off and the
 * undecorated shadow is on, so every other edge and corner is handled here by
 * calling the runtime's native resize-drag command. The handles are mounted
 * only for the normal (non-mini) desktop window on Windows.
 */
type Handle = {key: string; direction: WindowResizeDirection; className: string}

const HANDLES: readonly Handle[] = [
  {key: 'north', direction: 'North', className: 'north'},
  {key: 'south', direction: 'South', className: 'south'},
  {key: 'west', direction: 'West', className: 'west'},
  {key: 'east', direction: 'East', className: 'east'},
  {key: 'north-west', direction: 'NorthWest', className: 'north-west'},
  {key: 'north-east', direction: 'NorthEast', className: 'north-east'},
  {key: 'south-west', direction: 'SouthWest', className: 'south-west'},
  {key: 'south-east', direction: 'SouthEast', className: 'south-east'}
]

export function WindowResizeHandles({isMaximized}: Readonly<{isMaximized: boolean}>) {
  // macOS uses a native title bar and Linux keeps working native borders;
  // only the frameless Windows window needs these handles.
  if (desktopChromePlatform !== 'windows' || isMaximized) return null
  return (
    <div className="window-resize-handles" aria-hidden="true">
      {HANDLES.map(handle => (
        <div
          key={handle.key}
          className={`window-resize-handle window-resize-handle-${handle.className}`}
          onPointerDown={event => {
            if (event.button !== 0) return
            event.preventDefault()
            void startResizeMainWindow(handle.direction).catch(() => undefined)
          }}
        />
      ))}
    </div>
  )
}
