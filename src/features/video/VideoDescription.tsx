import {queryOptions, useQuery} from '@tanstack/react-query'
import {ChevronDown, Copy} from '../../shared/icons'
import {useId, useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react'
import {bilibiliVideoLink} from '../../domain/bilibili'
import type {TrackSource} from '../../domain/track'
import {commandErrorMessage, getVideoDescription} from '../../services/desktopApi'
import {copyText} from '../../shared/copyText'
import {accountQueryKey} from '../../services/queryKeys'

export function videoDescriptionBvid(source: Pick<TrackSource, 'provider' | 'bvid'>) {
  if (source.provider === 'bilibili' && bilibiliVideoLink(source)) return `BV${source.bvid.slice(2)}`
  return undefined
}

export function videoDescriptionQuery(bvid: string | undefined) {
  return queryOptions({
    queryKey: accountQueryKey('video-description', bvid),
    queryFn: () => getVideoDescription(bvid!),
    enabled: Boolean(bvid),
    staleTime: 5 * 60_000,
    retry: false
  })
}

export function CommentVideoDescription({bvid}: {readonly bvid: string}) {
  const {data} = useQuery(videoDescriptionQuery(bvid))
  return data?.description ? <DescriptionPreview key={bvid} text={data.description} /> : null
}

function DescriptionPreview({text}: {readonly text: string}) {
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const content = useRef<HTMLParagraphElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const node = content.current!
    const measure = () => setOverflows(node.scrollHeight > 3 * Number.parseFloat(getComputedStyle(node).lineHeight) + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text, expanded])

  return (
    <section className="comment-video-description" aria-label="视频简介">
      <strong>视频简介</strong>
      <p id={id} ref={content} className="video-description-text" data-collapsed={!expanded} data-native-text-selection>
        {text}
      </p>
      {overflows && (
        <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起' : '展开'}
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    </section>
  )
}

function scrollDescription(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
  const {clientHeight, scrollHeight, scrollTop} = event.currentTarget
  const down = event.key === 'ArrowDown'
  if (down ? scrollTop + clientHeight >= scrollHeight - 1 : scrollTop <= 0) return
  event.currentTarget.scrollTop += down ? 56 : -56
  event.preventDefault()
}

export function VideoDescriptionBody({bvid, title, directional = false}: {readonly bvid: string; readonly title: string; readonly directional?: boolean}) {
  const result = useQuery(videoDescriptionQuery(bvid))
  const [notice, setNotice] = useState('')
  const detail = result.data
  const description = detail?.description
  const date = detail?.publishedAt ? new Date(detail.publishedAt * 1000).toLocaleDateString() : undefined
  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions -- The scroll region must accept keyboard and D-pad scrolling. */}
      <div className="video-description-scroll" role="region" tabIndex={0} aria-label="简介内容" onKeyDown={directional ? scrollDescription : undefined}>
        <h4>{detail?.title || title}</h4>
        <div className="video-description-meta">
          {detail?.uploaderName && <span>{detail.uploaderName}</span>}
          <span>{bvid}</span>
          {date && <span>{date}</span>}
        </div>
        {result.isPending ? (
          <p role="status">正在读取简介…</p>
        ) : result.isError ? (
          <p role="alert">{commandErrorMessage(result.error, '暂时无法读取简介')}</p>
        ) : (
          <p className="video-description-text" data-native-text-selection>
            {description || '这条视频没有简介'}
          </p>
        )}
      </div>
      {(description || result.isError) && (
        <footer className="video-description-footer">
          <span role="status">{notice}</span>
          {description ? (
            <button
              type="button"
              onClick={() =>
                void copyText(description).then(
                  () => setNotice('已复制简介'),
                  () => setNotice('复制失败，可选中简介手动复制')
                )
              }
            >
              <Copy size={16} aria-hidden="true" /> 复制简介
            </button>
          ) : (
            <button type="button" disabled={result.isFetching} onClick={() => void result.refetch()}>
              重试
            </button>
          )}
        </footer>
      )}
    </>
  )
}
