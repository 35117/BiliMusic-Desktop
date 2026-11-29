import {useRef, useState} from 'react'
import {useMarquee} from '../../shared/useMarquee'

export function ScrollingTrackTitle({text, enabled, onActivate}: {readonly text: string; readonly enabled: boolean; readonly onActivate?: () => void}) {
  const viewport = useRef<HTMLSpanElement>(null),
    track = useRef<HTMLSpanElement>(null),
    copy = useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = useState(false)
  const scrolling = useMarquee(viewport, track, copy, text, enabled && !expanded)
  const activate = () => {
    setExpanded(value => !value)
    onActivate?.()
  }
  const label = onActivate ? `复制视频链接并查看完整歌名：${text}` : `查看完整歌名：${text}`
  return (
    <h1 className="lyrics-track-title" data-scrolling={scrolling || undefined} data-expanded={expanded || undefined}>
      <button
        type="button"
        className="lyrics-title-button"
        aria-expanded={expanded}
        aria-label={label}
        title={onActivate ? `点击复制视频链接并查看完整歌名\n${text}` : text}
        data-copy-link={onActivate ? 'true' : undefined}
        onClick={activate}
      >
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
            <path d="M4 6.5 8 10.5 12 6.5" />
          </svg>
        </span>
      </button>
    </h1>
  )
}
