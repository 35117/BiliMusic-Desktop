import {ConfirmRemovalDialog} from '../../shared/ConfirmRemovalDialog'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {Download, FolderPlus, ListPlus, Sparkles, Trash2} from '../../shared/icons'
import {FloatingListActions} from '../../shared/FloatingListActions'
import {accountEpoch} from '../../services/accountScope'
import {commandErrorMessage, removeLinkedVideos} from '../../services/desktopApi'
import type {LinkedFolder} from '../../domain/bilibili'
import type {Track} from '../../domain/track'
import {chooseDownload} from '../downloads/downloadRequest'
import {downloadSelectionMessage, prepareDownloadSelection} from '../downloads/downloadSelection'
import {usePlayerStore} from '../player/playerStore'
import {chooseTrackPlaylist} from './trackActionStore'
import {useTrackSelection} from './useTrackSelection'
import {resolveLinkedSelection} from './linkedSelection'
import {useLinkedMatchControls} from './LinkedMatchControls'
export {LinkedMatchStatus} from './LinkedMatchControls'

export function LinkedSelectionActions({
  folderId,
  selection,
  total,
  onFolderChanged,
  onChoosePlaylist = chooseTrackPlaylist,
  toolbarClass = 'track-selection-controls',
  renderToolbar
}: {
  readonly folderId: number
  readonly selection: ReturnType<typeof useTrackSelection>
  readonly total: number
  readonly onFolderChanged: (folder: LinkedFolder) => void
  readonly onChoosePlaylist?: (tracks: Track[]) => void
  readonly toolbarClass?: string
  readonly renderToolbar?: (controls: ReactNode) => ReactNode
}) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const matching = useLinkedMatchControls(folderId)
  const [confirmed, setConfirmed] = useState<string[]>()
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const run = async (action: () => Promise<void>) => {
    const epoch = accountEpoch()
    setBusy(true)
    setMessage('')
    try {
      await action()
    } catch (cause) {
      if (alive.current && epoch === accountEpoch()) setMessage(commandErrorMessage(cause))
    } finally {
      if (alive.current && epoch === accountEpoch()) setBusy(false)
    }
  }
  const apply = (target: 'queue' | 'playlist' | 'download') =>
    run(async () => {
      if (target === 'download') {
        const result = await prepareDownloadSelection(selection.selected, undefined, () => alive.current)
        if (!result) return
        chooseDownload(result.tracks)
        setMessage(downloadSelectionMessage(result.failed, result.tracks.length))
        return
      }
      const result = await resolveLinkedSelection(selection.selected, () => alive.current)
      if (!result) return
      const {tracks, failed} = result
      if (tracks.length) {
        if (target === 'queue') usePlayerStore.getState().playNext(tracks)
        else onChoosePlaylist(tracks)
      }
      if (failed) setMessage(`${failed} 个视频未能读取可用分 P。`)
      else if (target === 'queue') setMessage(`已将 ${tracks.length} 首设为下一首播放`)
    })
  const remove = async (ids: string[], current: () => boolean) => {
    const result = await removeLinkedVideos(folderId, ids)
    if (!current()) return
    onFolderChanged(result.folder)
    selection.forget(result.removed)
    if (result.failed.length) {
      setConfirmed(result.failed.map(item => item.bvid))
      throw new Error(`已移除 ${result.removed.length} 个，失败 ${result.failed.length} 个：${result.failed[0].message}`)
    }
    setMessage(`已从 B 站收藏夹移除 ${result.removed.length} 个视频`)
  }
  const selectedCount = selection.selected.length
  const controls = (
    <div className={toolbarClass} role="group" aria-label="视频选择">
      <button type="button" className="ui-btn ui-btn-ghost" data-focus="linked-select-all" onClick={selection.all} disabled={!total || busy}>
        {selectedCount === total && total > 0 ? '取消全选' : '全选'}
      </button>
      <span role="status">已选 {selectedCount} 首</span>
      <button
        type="button"
        className="ui-btn ui-btn-ghost track-selection-done"
        data-focus="linked-selection-done"
        disabled={busy}
        onClick={() => {
          setMessage('')
          selection.exit()
        }}
      >
        完成
      </button>
    </div>
  )
  const feedback = busy ? '正在处理…' : message
  return (
    <>
      {renderToolbar ? renderToolbar(controls) : selection.selecting && controls}
      {selection.selecting && selectedCount > 0 && (
        <FloatingListActions>
          <div className="track-bulk-actions linked-bulk-actions" role="group" aria-label="视频批量操作">
            <button type="button" className="ui-btn ui-btn-ghost" data-focus="linked-play-next" disabled={busy} onClick={() => void apply('queue')}>
              <ListPlus size={16} />
              下一首播放
            </button>
            <button type="button" className="ui-btn ui-btn-ghost" data-focus="linked-add-to-playlist" disabled={busy} onClick={() => void apply('playlist')}>
              <FolderPlus size={16} />
              加入歌单
            </button>
            <button type="button" className="ui-btn ui-btn-ghost" data-focus="linked-download" disabled={busy} onClick={() => void apply('download')}>
              <Download size={16} />
              下载所选
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-ghost"
              data-focus="linked-auto-match"
              title="同时匹配歌曲信息与歌词"
              disabled={busy || !matching.canStart}
              onClick={() => {
                setMessage('')
                void matching.start(selection.selected)
              }}
            >
              <Sparkles size={16} />
              自动匹配
            </button>
            <button type="button" className="ui-btn ui-btn-ghost action-danger" data-focus="linked-remove-selected" title="每次最多移除 50 个视频" disabled={busy || selectedCount > 50} onClick={() => setConfirmed(selection.selected.map(track => track.source.bvid))}>
              <Trash2 size={16} />
              移除所选
            </button>
          </div>
        </FloatingListActions>
      )}
      {selection.selecting && feedback && (
        <p className="batch-message" role="status">
          {feedback}
        </p>
      )}
      {confirmed && (
        <ConfirmRemovalDialog title="从 B 站收藏夹移除" confirmLabel="移除视频" onClose={() => setConfirmed(undefined)} onConfirm={current => remove(confirmed, current)}>
          移除已选的 {confirmed.length} 个视频及其全部分 P？所选视频也会从对应的 B 站收藏夹移除。
        </ConfirmRemovalDialog>
      )}
    </>
  )
}
