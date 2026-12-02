import type {KeyboardEvent, ReactNode} from 'react'

export function DialogScrollRegion({label, children, initialFocus = false, className = ''}: {readonly label: string; readonly children: ReactNode; readonly initialFocus?: boolean; readonly className?: string}) {
  const scroll = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    const region = event.currentTarget
    const previous = region.scrollTop
    region.scrollTop += event.key === 'ArrowDown' ? 56 : -56
    // At the edge, let directional focus move on to the header or footer.
    if (region.scrollTop !== previous) event.preventDefault()
  }
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- long text must be keyboard scrollable even without form controls
    <div className={`dialog-scroll-body ${className}`} role="region" aria-label={label} tabIndex={0} data-dialog-autofocus={initialFocus || undefined} onKeyDown={scroll}>
      {children}
    </div>
  )
}
