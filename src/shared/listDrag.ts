export type DragPoint = {x: number; y: number}
export type DropSide = 'before' | 'after'
export type ListDrop = {row: HTMLElement; position: DropSide; axis?: 'x' | 'rtl'}
type Viewport = {left: number; right: number; top: number; bottom: number}
type DragOptions<T extends ListDrop> = {
  list: HTMLElement
  row: HTMLElement
  pointer: number
  start: DragPoint
  scroller: Element
  header?: HTMLElement | null
  kind: 'order' | 'queue'
  moveX?: boolean
  valid: () => boolean
  hitTest: (point: DragPoint, origin: Viewport) => T | undefined
  onEnd: () => void
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))
const frameTime = 1000 / 60

export function verticalScrollContainer(list: HTMLElement): Element {
  let fallback: Element | undefined
  for (let parent: Element | null = list; parent; parent = parent.parentElement) {
    if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) continue
    fallback ??= parent
    if (parent.scrollHeight > parent.clientHeight) return parent
  }
  return fallback ?? document.scrollingElement ?? document.documentElement
}

export function dragScrollDelta(y: number, top: number, bottom: number, elapsed: number) {
  const edge = Math.min(56, (bottom - top) / 4)
  if (edge <= 0) return 0
  const up = clamp((top + edge - y) / edge, 0, 1)
  const down = clamp((y - bottom + edge) / edge, 0, 1)
  return (down - up) * 880 * (clamp(elapsed, 0, 32) / 1000)
}

export function startListDrag<T extends ListDrop>({list, row, pointer, start, scroller, header, kind, moveX, valid, hitTest, onEnd}: DragOptions<T>) {
  const initial = row.getBoundingClientRect()
  const grab = {x: start.x - initial.left, y: start.y - initial.top}
  const dragAttribute = `data-${kind}-dragging`
  const dropAttribute = `data-${kind}-drop`
  const axisAttribute = `data-${kind}-drop-axis`
  const xProperty = `--${kind}-drag-x`
  const yProperty = `--${kind}-drag-y`
  let point = start
  let paintedPoint: DragPoint | undefined
  let painted = {x: 0, y: 0}
  let drop: T | undefined
  let frame: number | undefined
  let previousFrame: number | undefined
  let remainder = 0
  let active = false
  let ended = false

  try {
    list.setPointerCapture(pointer)
  } catch {
    // The pointer may disappear while the view is closing.
    return
  }

  const isCurrent = () => list.isConnected && list.contains(row) && !list.closest('[hidden],[inert]') && valid()
  const moved = (next: DragPoint) => active || Math.max(Math.abs(start.x - next.x), Math.abs(start.y - next.y)) >= 5
  const bounds = () => {
    if (scroller === document.scrollingElement) return {top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight}
    const rect = scroller.getBoundingClientRect()
    const left = rect.left + scroller.clientLeft
    const top = rect.top + scroller.clientTop
    return {left: Math.max(0, left), right: Math.min(window.innerWidth, left + scroller.clientWidth), top: Math.max(0, top), bottom: Math.min(window.innerHeight, top + scroller.clientHeight)}
  }
  const measure = (next: DragPoint) => {
    const viewport = bounds()
    const rect = row.getBoundingClientRect()
    const origin = {left: rect.left - painted.x, right: rect.right - painted.x, top: rect.top - painted.y, bottom: rect.bottom - painted.y}
    const toolbar = header?.getBoundingClientRect()
    const top = toolbar && toolbar.top <= viewport.top + 1 ? Math.min(viewport.bottom, Math.max(viewport.top, toolbar.bottom)) : viewport.top
    const inside = next.x >= viewport.left && next.x < viewport.right && next.y >= viewport.top && next.y < viewport.bottom && top < viewport.bottom
    const position = {x: clamp(next.x, viewport.left, viewport.right - 1), y: clamp(next.y, top, viewport.bottom - 1)}
    return {viewport, top, origin, rect, position, inside, target: inside ? hitTest(position, origin) : undefined}
  }

  const paintDrop = (target?: T) => {
    if (drop?.row === target?.row && drop?.position === target?.position && drop?.axis === target?.axis) return
    drop?.row.removeAttribute(dropAttribute)
    drop?.row.removeAttribute(axisAttribute)
    drop = target
    if (target) {
      target.row.setAttribute(dropAttribute, target.position)
      if (target.axis) target.row.setAttribute(axisAttribute, target.axis)
    }
  }

  const finish = (finalPoint?: DragPoint): T | undefined => {
    if (ended) return
    let target: T | undefined
    if (finalPoint && isCurrent() && moved(finalPoint)) {
      const paintedHere = finalPoint.x === paintedPoint?.x && finalPoint.y === paintedPoint.y
      target = paintedHere && (!drop || list.contains(drop.row)) ? drop : measure(finalPoint).target
    }
    ended = true
    if (frame !== undefined) cancelAnimationFrame(frame)
    scroller.removeEventListener('scroll', schedule)
    window.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', schedule)
    window.removeEventListener('blur', abort)
    paintDrop()
    row.style.removeProperty(xProperty)
    row.style.removeProperty(yProperty)
    row.removeAttribute(dragAttribute)
    onEnd()
    if (list.hasPointerCapture(pointer)) list.releasePointerCapture(pointer)
    return target
  }
  const abort = () => finish()

  function schedule() {
    if (!ended && frame === undefined) frame = requestAnimationFrame(update)
  }

  function update(now: number) {
    frame = undefined
    if (!isCurrent()) {
      finish()
      return
    }
    if (!moved(point)) return
    const {viewport, top, origin, rect, position, inside, target} = measure(point)
    if (!rect.width || !rect.height) {
      finish()
      return
    }
    const elapsed = previousFrame === undefined ? frameTime : now - previousFrame
    const scroll = scroller.scrollTop
    const limit = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const velocity = inside ? dragScrollDelta(position.y, top, viewport.bottom, elapsed) : 0
    const canScroll = (velocity < 0 && scroll > 0) || (velocity > 0 && scroll < limit)
    const distance = canScroll ? (remainder * velocity > 0 ? remainder : 0) + velocity : 0
    const nextScroll = clamp(scroll + Math.trunc(distance), 0, limit)
    remainder = distance - (nextScroll - scroll)
    const next = {
      x: moveX ? clamp(position.x - grab.x, viewport.left, viewport.right - rect.width) - origin.left : 0,
      y: clamp(position.y - grab.y, top, viewport.bottom - rect.height) - origin.top + nextScroll - scroll
    }
    // Hit testing, geometry and scroll limits above use the same layout snapshot.
    // A scroll write can reveal a new target on the next frame.
    if (!active) row.setAttribute(dragAttribute, '')
    if (nextScroll !== scroll) scroller.scrollTop = nextScroll
    if (next.x !== painted.x) row.style.setProperty(xProperty, `${next.x}px`)
    if (next.y !== painted.y) row.style.setProperty(yProperty, `${next.y}px`)
    paintDrop(target)
    active = true
    painted = next
    paintedPoint = point
    previousFrame = canScroll ? now : undefined
    if (canScroll) schedule()
  }

  scroller.addEventListener('scroll', schedule, {passive: true})
  window.addEventListener('scroll', schedule, {passive: true})
  window.addEventListener('resize', schedule)
  window.addEventListener('blur', abort)
  return {
    pointer,
    move(next: DragPoint) {
      point = next
      schedule()
    },
    finish
  }
}
