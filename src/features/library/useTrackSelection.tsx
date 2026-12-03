import {BatchMatchButton} from './BatchMatchButton'
import {LinkedMatchButton} from './LinkedMatchControls'
import {accountEpoch} from '../../services/accountScope'
import {useEffect, useRef, useState} from 'react'
import {Download, EyeOff, FolderPlus, ListPlus, Trash2} from '../../shared/icons'
import type {Track} from '../../domain/track'
import {commandErrorMessage} from '../../services/desktopApi'
import {useDownloadBatch} from '../downloads/downloadBatch'
import {chooseDownload} from '../downloads/downloadRequest'
import {downloadSelectionMessage, prepareDownloadSelection} from '../downloads/downloadSelection'
import {usePlayerStore} from '../player/playerStore'
import {chooseTrackPlaylist} from './trackActionStore'

export function useTrackSelection(tracks: Track[]) {
  const [selecting, setSelecting] = useState(false)
  const [ids, setIds] = useState<Set<string>>(() => new Set())
  const selected = tracks.filter(track => ids.has(track.id))
  const toggle = (id: string) =>
    setIds(existing => {
      const next = new Set(existing)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const exit = () => {
    setSelecting(false)
    setIds(new Set())
  }
  return {
    selecting,
    ids,
    selected,
    toggle,
    exit,
    forget: (removed: string[]) => {
      const exclude = new Set(removed)
      setIds(existing => new Set([...existing].filter(id => !tracks.some(track => track.id === id && exclude.has(track.source.bvid)))))
    },
    enter: () => setSelecting(true),
    all: () => setIds(selected.length === tracks.length ? new Set() : new Set(tracks.map(track => track.id)))
  }
}

export function BatchTrackActions({
  selection,
  total,
  onRemove,
  onDelete,
  onHide,
  onMatched,
  downloadScope,
  allowAutoMatch = false,
  linkedFolderId,
  onChoosePlaylist = chooseTrackPlaylist
}: {
  readonly selection: ReturnType<typeof useTrackSelection>
  readonly total: number
  readonly allowAutoMatch?: boolean
  readonly linkedFolderId?: number
  readonly onChoosePlaylist?: (tracks: Track[]) => void
  readonly downloadScope?: string
  readonly onHide?: (tracks: Track[]) => Promise<void>
  readonly onRemove?: (tracks: Track[]) => Promise<void>
  readonly onDelete?: (tracks: Track[]) => void
  readonly onMatched?: (ids: ReadonlySet<string>) => void
}) {
  const {selected, all, exit} = selection
  const downloading = useDownloadBatch(state => state.busy)
  const [message, setMessage] = useState('')
  const [removing, setRemoving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const download = async () => {
    const epoch = accountEpoch()
    const current = () => alive.current && accountEpoch() === epoch
    setRemoving(true)
    setMessage('')
    try {
      const result = await prepareDownloadSelection(selected, downloadScope, current)
      if (!result || !current()) return
      chooseDownload(result.tracks)
      setMessage(downloadSelectionMessage(result.failed, result.tracks.length))
    } catch (cause) {
      if (current()) setMessage(commandErrorMessage(cause))
    } finally {
      if (current()) setRemoving(false)
    }
  }
  return (
    <>
      <div className="collection-actions batch-actions">
        <button onClick={all} disabled={removing}>
          {selected.length === total ? '取消全选' : '全选'}
        </button>
        <span role="status">已选 {selected.length} 首</span>
        <button
          disabled={!selected.length || removing}
          onClick={() => {
            usePlayerStore.getState().playNext(selected)
            setMessage(`已将 ${selected.length} 首设为下一首播放`)
          }}
        >
          <ListPlus size={16} />
          下一首播放
        </button>
        <button
          disabled={!selected.length || removing}
          onClick={() => {
            setRemoving(true)
            try {
              const scope = accountEpoch()
              if (scope === accountEpoch()) onChoosePlaylist(selected)
            } catch (cause) {
              setMessage(commandErrorMessage(cause))
            } finally {
              setRemoving(false)
            }
          }}
        >
          <FolderPlus size={16} />
          加入歌单
        </button>
        {selected.some(track => track.source.provider === 'bilibili') && (
          <button disabled={downloading || removing} onClick={() => void download()}>
            <Download size={16} />
            下载所选
          </button>
        )}
        {linkedFolderId ? <LinkedMatchButton folderId={linkedFolderId} tracks={selected} /> : allowAutoMatch && <BatchMatchButton tracks={selected} onMatched={onMatched} />}
        {onHide && (
          <button
            disabled={!selected.length || removing}
            onClick={() => {
              setRemoving(true)
              void onHide(selected)
                .catch(e => {
                  setMessage(commandErrorMessage(e))
                })
                .finally(() => {
                  setRemoving(false)
                })
            }}
          >
            <EyeOff size={16} />
            隐藏所选
          </button>
        )}
        {onRemove && (
          <button disabled={!selected.length || removing} onClick={() => setConfirmRemove(true)}>
            移除所选
          </button>
        )}
        {onDelete && (
          <button disabled={!selected.length || removing} onClick={() => onDelete(selected)}>
            <Trash2 size={16} />
            删除
          </button>
        )}
        <button onClick={exit} disabled={removing}>
          完成
        </button>
      </div>
      {confirmRemove && onRemove && (
        <div className="collection-actions batch-actions">
          <span>从当前歌单移除已选的 {selected.length} 首歌曲？</span>
          <button
            disabled={removing || !selected.length}
            onClick={() => {
              setRemoving(true)
              void onRemove(selected)
                .then(() => exit())
                .catch(cause => setMessage(commandErrorMessage(cause)))
                .finally(() => {
                  setRemoving(false)
                  setConfirmRemove(false)
                })
            }}
          >
            确认移除
          </button>
          <button disabled={removing} onClick={() => setConfirmRemove(false)}>
            取消
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="batch-message">
          {message}
        </p>
      )}
    </>
  )
}
