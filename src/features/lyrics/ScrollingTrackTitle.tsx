import {useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react'
import {useMarquee} from '../../shared/useMarquee'
import {useOverlayDismiss} from '../../shared/useOverlayDismiss'

export function ScrollingTrackTitle({text, enabled, copyLink, isCurrent}: {readonly text: string; readonly enabled: boolean; readonly copyLink?: () => Promise<void>; readonly isCurrent?: () => boolean}) {
  const viewport = useRef<HTMLSpanElement>(null),
    track = useRef<HTMLSpanElement>(null),
    copy = useRef<HTMLSpanElement>(null),
    area = useRef<HTMLDivElement>(null),
    reveal = useRef<HTMLDivElement>(null),
    request = useRef(0)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [notice, setNotice] = useState('')
  const scrolling = useMarquee(viewport, track, copy, text, enabled && !expanded)
  const close = () => {
    ++request.current
    setExpanded(false)
    setNotice('')
  }
  useOverlayDismiss(reveal, expanded, () => {
    if (reveal.current?.contains(document.activeElement)) area.current?.querySelector('button')?.focus({preventScroll: true})
    close()
  })
  useLayoutEffect(() => {
    const version = request
    return () => {
      ++version.current
    }
  }, [])
  useEffect(() => {
    if (!expanded) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !area.current?.contains(event.target)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [expanded])
  const activate = () => {
    if (expanded) {
      close()
      return
    }
    setExpanded(true)
    if (!copyLink || isCurrent?.() === false) return
    const version = ++request.current
    const notify = (message: string) => {
      if (request.current === version && isCurrent?.() !== false) setNotice(message)
    }
    void copyLink().then(
      () => notify('已复制视频链接'),
      () => notify('复制失败，收起后可重试')
    )
  }
  const openLabel = copyLink ? '查看完整歌名并复制视频链接' : '查看完整歌名'
  const action = expanded ? '收起完整歌名' : openLabel
  const scrollKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (/^(ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/.test(event.key)) event.stopPropagation()
  }
  return (
    <div ref={area} className="lyrics-title-area">
      <h1 className="lyrics-track-title" data-scrolling={scrolling || undefined} data-expanded={expanded || undefined}>
        <button type="button" className="lyrics-title-button" data-playback-space-pointer aria-expanded={expanded} aria-controls={expanded ? id : undefined} aria-label={`${action}：${text}`} title={`${action}\n${text}`} onClick={activate}>
          <span ref={viewport} className="lyrics-title-viewport">
            <span ref={track} className="lyrics-title-track">
              <span ref={copy}>{text}</span>
              <span className="lyrics-title-repeat" aria-hidden="true">
                {text}
              </span>
            </span>
          </span>
          <span className="lyrics-title-chevron" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 9.5 8 5.5 12 9.5" />
            </svg>
          </span>
        </button>
      </h1>
      {expanded && (
        <div ref={reveal} id={id} className="lyrics-title-reveal">
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- The region scrolls with the keyboard when the full title overflows. */}
          <div className="lyrics-title-full" role="region" aria-label="完整歌名" tabIndex={0} onKeyDown={scrollKeys}>
            {text}
          </div>
          {copyLink && (
            <div className="lyrics-title-notice" role="status">
              {notice}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
