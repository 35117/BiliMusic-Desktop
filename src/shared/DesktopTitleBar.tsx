import {useEffect, useState} from 'react'
import {Copy, Minus, Square, X} from 'lucide-react'
import {windowControlLabel, windowControlOrder, type WindowControl} from '../domain/windowChrome'
import {closeMainWindow, desktopChromePlatform, minimizeMainWindow, toggleMaximizeMainWindow, watchWindowExpanded} from '../services/desktopWindow'

function runWindowControl(action: WindowControl) {
  if (action === 'minimize') void minimizeMainWindow().catch(() => undefined)
  else if (action === 'close') void closeMainWindow().catch(() => undefined)
  else void toggleMaximizeMainWindow().catch(() => undefined)
}

function controlIcon(action: WindowControl, expanded: boolean) {
  if (action === 'minimize') return <Minus size={16} />
  if (action === 'close') return <X size={16} />
  return expanded ? <Copy size={13} /> : <Square size={12} />
}

function DesktopWindowControls() {
  const [expanded, setExpanded] = useState(false)
  useEffect(() => watchWindowExpanded(setExpanded), [])
  return (
    <div className="desktop-window-controls" role="group" aria-label="窗口控制">
      {windowControlOrder.map(action => {
        const label = windowControlLabel(action, expanded)
        return (
          <button type="button" key={action} className="desktop-window-control" data-window-control={action} aria-label={label} title={label} onClick={() => runWindowControl(action)}>
            <span className="desktop-window-control-glyph" aria-hidden="true">
              {controlIcon(action, expanded)}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function DesktopTitleBar() {
  return (
    <header className="desktop-titlebar" data-desktop-titlebar="" data-platform={desktopChromePlatform}>
      <div className="desktop-titlebar-drag" data-tauri-drag-region aria-hidden="true" />
      {desktopChromePlatform !== 'macos' && <DesktopWindowControls />}
    </header>
  )
}
