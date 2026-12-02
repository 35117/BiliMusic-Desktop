export type DesktopPlatform = 'windows' | 'macos' | 'linux'
export type WindowControl = 'minimize' | 'toggle-maximize' | 'close'

/** The edge or corner a native resize drag starts from. Mirrors Tauri's ResizeDirection. */
export type WindowResizeDirection = 'East' | 'North' | 'NorthEast' | 'NorthWest' | 'South' | 'SouthEast' | 'SouthWest' | 'West'

/** Desktop UAs only; iPadOS is handled by `isMobile` before this runs. */
export function desktopPlatform(userAgent: string): DesktopPlatform {
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos'
  if (/Linux/i.test(userAgent) && !/Android/i.test(userAgent)) return 'linux'
  return 'windows'
}

export const windowControlOrder: readonly WindowControl[] = ['minimize', 'toggle-maximize', 'close']

export function windowControlLabel(action: WindowControl, expanded = false): string {
  switch (action) {
    case 'minimize':
      return '最小化'
    case 'close':
      return '关闭'
    case 'toggle-maximize':
      return expanded ? '还原窗口' : '最大化窗口'
  }
}
