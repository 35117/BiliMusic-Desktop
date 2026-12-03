import type {ReactNode} from 'react'
import {useExtensionIconTheme} from '../services/extensionIconTheme'
import type {IconSlot} from './icons'

const slots = {play: 'play', pause: 'pause', previous: 'skip-back', next: 'skip-forward', queue: 'list-music'} as const satisfies Record<string, IconSlot>

export function ThemeControlIcon({slot, vectorSlot = slots[slot], children}: Readonly<{slot: keyof typeof slots; vectorSlot?: IconSlot; children: ReactNode}>) {
  const useVector = useExtensionIconTheme(state => Boolean(state.document?.icons[vectorSlot]))
  return (
    <span className="theme-control-icon" data-theme-icon={useVector ? undefined : slot} aria-hidden="true">
      {children}
    </span>
  )
}
