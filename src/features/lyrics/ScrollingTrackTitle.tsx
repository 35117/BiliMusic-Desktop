import {Check, CircleAlert, Copy} from '../../shared/icons'
import {useLayoutEffect, useRef, useState} from 'react'
import {useMarquee} from '../../shared/useMarquee'

const feedback = {
  idle: {icon: Copy, message: ''},
  copied: {icon: Check, message: '已复制视频链接'},
  failed: {icon: CircleAlert, message: '复制失败，点击歌名重试'}
}

export function ScrollingTrackTitle({text, enabled, copyLink, isCurrent}: {readonly text: string; readonly enabled: boolean; readonly copyLink?: () => Promise<void>; readonly isCurrent?: () => boolean}) {
  const viewport = useRef<HTMLSpanElement>(null),
    track = useRef<HTMLSpanElement>(null),
    copy = useRef<HTMLSpanElement>(null),
    request = useRef(0),
    feedbackTimer = useRef<number | undefined>(undefined)
  const [status, setStatus] = useState<keyof typeof feedback>('idle')
  const scrolling = useMarquee(viewport, track, copy, text, enabled)

  useLayoutEffect(() => {
    const version = request
    return () => {
      ++version.current
      window.clearTimeout(feedbackTimer.current)
    }
  }, [])

  const activate = () => {
    if (!copyLink || isCurrent?.() === false) return
    const version = ++request.current
    window.clearTimeout(feedbackTimer.current)
    setStatus('idle')
    const notify = (next: 'copied' | 'failed') => {
      if (request.current !== version || isCurrent?.() === false) return
      setStatus(next)
      feedbackTimer.current = window.setTimeout(() => setStatus('idle'), 1800)
    }
    void copyLink().then(
      () => notify('copied'),
      () => notify('failed')
    )
  }

  const title = (
    <span ref={viewport} className="lyrics-title-viewport">
      <span ref={track} className="lyrics-title-track">
        <span ref={copy}>{text}</span>
        <span className="lyrics-title-repeat" aria-hidden="true">
          {text}
        </span>
      </span>
    </span>
  )
  const {icon: Icon, message} = feedback[status]
  return (
    <h1 className="lyrics-track-title" data-scrolling={scrolling || undefined}>
      {copyLink ? (
        <>
          <button type="button" className="lyrics-title-button" data-playback-space-pointer aria-label={`复制视频链接：${text}`} onClick={activate}>
            {title}
            <Icon size={14} className="lyrics-title-copy-icon" data-copy-status={status} aria-hidden="true" />
          </button>
          <span className="lyrics-title-feedback" role="status">
            {message}
          </span>
        </>
      ) : (
        title
      )}
    </h1>
  )
}
