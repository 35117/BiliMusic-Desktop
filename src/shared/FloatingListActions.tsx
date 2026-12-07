import {createPortal} from 'react-dom'
import {useCallback, useContext, useState, type ReactNode} from 'react'
import {ListActivity} from './useListMotion'
import './floating-list-actions.css'

export function FloatingListActions({children}: {readonly children: ReactNode}) {
  const active = useContext(ListActivity)
  const [target, setTarget] = useState<Element>()
  const anchor = useCallback((node: HTMLSpanElement | null) => {
    if (node) setTarget(node.closest('.mobile-page, .app-shell, .large-shell') ?? document.body)
  }, [])
  const panel = <div className="floating-list-actions">{children}</div>
  return (
    <>
      <span ref={anchor} hidden />
      {active && target && createPortal(panel, target)}
      {active && typeof document === 'undefined' && panel}
    </>
  )
}
