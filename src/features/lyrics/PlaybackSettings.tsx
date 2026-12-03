import {accountQueryKey} from '../../services/queryKeys'
import {accountEpoch} from '../../services/accountScope'
import {Headphones, Monitor} from '../../shared/icons'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {TouchOptions} from '../../shared/TouchOptions'
import {isMobile} from '../../services/platform'
import {useState} from 'react'
import type {Track} from '../../domain/track'
import {commandErrorMessage} from '../../services/desktopApi'
import {getMediaOptions, getMediaPreferences, setMediaPreferences} from '../../services/mediaSources'

export function PlaybackSettings({track, kind, onChanged}: {readonly track: Track; readonly kind: 'audio' | 'video'; readonly onChanged: () => void | Promise<void>}) {
  const client = useQueryClient()
  const supported = track.source.provider === 'bilibili'
  const options = useQuery({
    queryKey: accountQueryKey('media-options', track.id),
    queryFn: () => getMediaOptions(track.source.bvid, track.source.cid),
    staleTime: 60_000,
    enabled: supported
  })
  const preferences = useQuery({
    queryKey: accountQueryKey('media-preferences'),
    queryFn: getMediaPreferences,
    enabled: supported
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const audio = kind === 'audio'
  const field = audio ? 'audioId' : 'videoHeight'
  const choices = options.data?.[kind]
  const selected = preferences.data?.[field] ?? 0
  const missing = selected !== 0 && choices && !choices.some(choice => choice.id === selected)
  const queryError = options.error || preferences.error

  async function change(value: number) {
    setBusy(true)
    setError('')
    const epoch = accountEpoch(),
      previous = preferences.data
    let saved = false
    try {
      const updated = await setMediaPreferences({[field]: value})
      if (epoch !== accountEpoch()) return
      saved = true
      client.setQueryData(accountQueryKey('media-preferences'), updated)
      await onChanged()
    } catch (cause) {
      if (saved && previous && epoch === accountEpoch()) {
        try {
          const restored = await setMediaPreferences({[field]: previous[field]})
          client.setQueryData(accountQueryKey('media-preferences'), restored)
        } catch {
          /* restoring the previous preference is best-effort */
        }
      }
      setError(commandErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!supported) return null
  let automatic = audio ? '自动 · 最高 AAC 音质' : '自动 · 优先流畅'
  if (options.data?.progressiveMp4 && choices?.length === 0) automatic = audio ? '自动 · MP4 原始音轨' : '自动 · 原始画质'
  const touchOptions = [{value: '0', label: automatic}, ...(choices ?? []).map(choice => ({value: String(choice.id), label: choice.label})), ...(missing ? [{value: String(selected), label: isMobile ? '已记住偏好' : audio ? '已记住偏好 · 本曲使用可用音质' : '已记住偏好 · 本片自动适配'}] : [])]
  return (
    <div className="playback-quality-settings" data-kind={kind}>
      <TouchOptions icon={audio ? <Headphones size={17} /> : <Monitor size={17} />} label={audio ? '音质' : '清晰度'} selected={String(selected)} options={touchOptions} disabled={busy || !preferences.data || !choices} onChange={value => void change(Number(value))} />
      {(error || queryError) && (
        <p role="alert">
          {error || commandErrorMessage(queryError)}
          {queryError && (
            <button
              type="button"
              aria-label={`${audio ? '音质' : '画质'}加载失败，重新加载`}
              onClick={() => {
                void options.refetch()
                void preferences.refetch()
              }}
            >
              重新加载
            </button>
          )}
        </p>
      )}
      {busy && <small role="status">{audio ? '正在准备新音质，继续播放当前音源…' : '正在切换…'}</small>}
    </div>
  )
}
