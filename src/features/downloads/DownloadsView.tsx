import {useListRows} from '../../shared/useListRows'
import {useListDataDuringNavigation, useListReveal} from '../../shared/useListMotion'
import {ListSkeleton} from '../../shared/ListSkeleton'
import {accountQueryKey} from '../../services/queryKeys'
import {DiagnosticsViewer} from '../settings/DiagnosticsSettings'
import {chooseDownload} from './downloadRequest'
import {Artwork} from '../../shared/Artwork'
import {accountEpoch} from '../../services/accountScope'
import {useOfflinePlayback} from '../player/offlinePlayback'
import {useDownloadDirectories, type DownloadMode} from './useDownloadDirectories'
import {directoryRows, downloadCount, downloadTitle, matchesDirectoryName, matchesDownload, matchesDownloadDirectory, matchesDownloadTrack, type DirectoryRow} from '../../domain/downloadDirectories'
import {isIOS, isAndroid} from '../../services/platform'
import {useDownloadBatch} from './downloadBatch'
import {useQuery} from '@tanstack/react-query'
import {ArrowLeft, CheckCircle2, ChevronRight, Download, Folder, FolderOutput, LoaderCircle, Play, RotateCcw, Search, Share, Trash2, TriangleAlert, X} from '../../shared/icons'
import {useEffect, useMemo, useRef, useState} from 'react'
import type {KeyboardEvent as ReactKeyboardEvent} from 'react'
import {commandErrorMessage, exportDownloads, listDownloads} from '../../services/desktopApi'
import type {DownloadRecord} from '../../domain/downloads'
import type {Track} from '../../domain/track'
import {usePlayerStore} from '../player/playerStore'
import {TrackMenuButton} from '../library/TrackMenuButton'
import {CollectionDialog} from '../../shared/CollectionDialog'
import {showTrackMenu} from '../library/trackActionStore'
import {canRemoveDownload, canRetryDownload, DownloadRemovalDetails, DownloadSelectButton, DownloadSelectionControls, useDownloadRemoval} from './DownloadRemoval'

const modes: {id: DownloadMode; label: string}[] = [
  {id: 'all', label: '全部'},
  {id: 'collections', label: '按合集'},
  {id: 'playlists', label: '按歌单'}
]
const emptyRecords: DownloadRecord[] = []

const statusName: Record<DownloadRecord['status'], string> = {
  completed: '已下载',
  failed: '下载失败',
  missing: '文件已丢失',
  queued: '等待下载',
  downloading: '下载中'
}

export function DownloadsView({active = true}: {active?: boolean} = {}) {
  const {batch, busy} = useDownloadBatch()
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [notice, setNotice] = useState('')
  const [diagnostics, setDiagnostics] = useState(false)
  const [mode, setMode] = useState<DownloadMode>('all')
  const [selection, setSelection] = useState<{id: string; epoch: number}>()
  const [showAll, setShowAll] = useState(false)
  const [search, setSearch] = useState('')
  const [retrying, setRetrying] = useState<string | null>(null)
  const downloads = useQuery({
    queryKey: accountQueryKey('downloads'),
    queryFn: listDownloads,
    networkMode: 'always',
    refetchOnMount: 'always',
    refetchOnWindowFocus: active ? 'always' : false,
    refetchInterval: query => (busy || query.state.data?.some(item => item.status === 'queued' || item.status === 'downloading') ? 1000 : false)
  })
  const wasActive = useRef(active)
  const refetchDownloads = downloads.refetch
  useEffect(() => {
    const opened = active && !wasActive.current
    wasActive.current = active
    if (opened) void refetchDownloads({cancelRefetch: false})
  }, [active, refetchDownloads])
  const records = useListDataDuringNavigation(downloads.data, 'downloads') ?? emptyRecords
  const epoch = accountEpoch()
  const selectedId = selection?.epoch === epoch ? selection.id : undefined
  const offline = useOfflinePlayback()
  const keyword = search.trim().toLowerCase()
  const directories = useDownloadDirectories(records, mode, active, Boolean(keyword && mode === 'all'), Boolean(selectedId && showAll))
  const groups = mode === 'collections' ? directories.collectionGroups : directories.playlistGroups
  const group = groups.find(item => item.id === selectedId)
  const atDirectory = mode !== 'all' && !group
  const relatedIds = useMemo(() => {
    return new Set([...directories.collectionGroups, ...directories.playlistGroups].filter(item => matchesDirectoryName(item, keyword)).flatMap(item => item.records.map(record => record.id)))
  }, [directories.collectionGroups, directories.playlistGroups, keyword])
  const visibleGroups = useMemo(() => groups.filter(item => matchesDownloadDirectory(item, keyword)), [groups, keyword])
  const rows = useMemo((): DirectoryRow[] => {
    if (group) {
      const entries = directoryRows(group, showAll)
      if (matchesDirectoryName(group, keyword)) return entries
      return entries.filter(entry => (entry.kind === 'download' ? matchesDownload(entry.record, keyword) : matchesDownloadTrack(entry.track, keyword)))
    }
    if (mode !== 'all') return []
    return records.filter(record => matchesDownload(record, keyword) || relatedIds.has(record.id)).map(record => ({kind: 'download', record}))
  }, [group, showAll, keyword, mode, records, relatedIds])
  const visibleRecords = useMemo(() => rows.flatMap(row => (row.kind === 'download' ? [row.record] : [])), [rows])
  const scope = `downloads:${mode}:${group?.id ?? ''}`
  const removal = useDownloadRemoval(visibleRecords, `${scope}:${keyword}`)
  const loading = downloads.isLoading || Boolean(downloads.data && records === emptyRecords) || (!group && directories.loading)
  const list = useRef<HTMLDivElement>(null)
  const modeButton = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const directoryFocus = useRef(false)
  useEffect(() => {
    if (!directoryFocus.current) return
    directoryFocus.current = false
    ;(group ? backButton : modeButton).current?.focus({preventScroll: true})
  }, [group])
  const changeDirectory = (id?: string) => {
    directoryFocus.current = true
    setSelection(id ? {id, epoch} : undefined)
    setShowAll(false)
  }
  const rendered = useListRows(rows, scope, {active, manualFallback: true})
  const renderedGroups = useListRows(visibleGroups, `${mode}:directories`, {active: active && atDirectory, manualFallback: true})
  useListReveal(list, loading, Boolean(atDirectory ? visibleGroups.length : rows.length), active)
  const catalogPlayback = useMemo(() => {
    const library = offline.library ?? directories.local
    const result = new Map<string, Track[]>()
    for (const row of rows) {
      if (row.kind !== 'catalog' || !library) continue
      const {track} = row
      const exact = library.byId.get(track.id)
      const entries = track.resolveParts || track.source.cid <= 0 ? library.byVideo.get(track.source.bvid) : exact && [exact]
      if (entries?.length) result.set(track.id, entries)
    }
    return result
  }, [rows, offline.library, directories.local])
  const playableTracks = useMemo(
    () => [
      ...new Map(
        rows
          .flatMap(row => {
            if (row.kind === 'catalog') return catalogPlayback.get(row.track.id) ?? []
            return row.record.status === 'completed' && row.record.track ? [row.record.track] : []
          })
          .map(track => [track.id, track])
      ).values()
    ],
    [rows, catalogPlayback]
  )
  const playLocal = (track: Track) => void usePlayerStore.getState().playFromList(playableTracks, track.id)
  const act = async (item: DownloadRecord) => {
    const track = item.track
    if (!track) {
      setError('歌曲信息未加载，请稍后重试')
      return
    }
    const current = () => epoch === accountEpoch()
    setRetrying(item.id)
    setError('')
    try {
      if (item.status === 'completed') await usePlayerStore.getState().playFromList(playableTracks, track.id)
      else chooseDownload([track], item.status === 'missing' ? undefined : retryDirectory(item))
    } catch (cause) {
      if (current()) setError(commandErrorMessage(cause))
    } finally {
      if (current()) setRetrying(null)
    }
  }
  const exportFiles = async (items: DownloadRecord[]) => {
    const current = () => epoch === accountEpoch()
    setError('')
    setNotice('')
    setExporting(true)
    try {
      await exportDownloads(items.map(item => item.id))
      if (current() && isAndroid) setNotice('已保存到下载目录，可在系统文件管理器中查看')
    } catch (cause) {
      if (current()) setError(commandErrorMessage(cause))
    } finally {
      if (current()) setExporting(false)
    }
  }
  useEffect(() => {
    const reset = () => {
      setExporting(false)
      setRetrying(null)
      setError('')
      setNotice('')
    }
    window.addEventListener('bilimusic-account-changing', reset)
    return () => window.removeEventListener('bilimusic-account-changing', reset)
  }, [])
  const selectedExports = removal.selected.filter(item => item.status === 'completed')
  const selectedRetries = removal.selected.filter(item => item.track && canRetryDownload(item))
  const retrySelected = () => {
    const tracks = selectedRetries.flatMap(item => (item.track ? [item.track] : []))
    const destinations = Object.fromEntries(selectedRetries.flatMap(item => (item.status === 'failed' ? [[item.trackId, retryDirectory(item)]] : [])))
    chooseDownload(tracks, undefined, destinations)
  }
  const visibleList = atDirectory ? renderedGroups : rendered
  const emptyTitle = group ? '此目录暂无下载' : '还没有下载'
  return (
    <section className="downloads-view library-tab-content">
      <header>
        <h2>下载</h2>
      </header>
      <div className="downloads-toolbar">
        <div className="downloads-switch" role="group" aria-label="下载视图">
          {modes.map(option => (
            <button
              key={option.id}
              type="button"
              ref={option.id === mode ? modeButton : undefined}
              className="ui-btn ui-btn-ghost"
              aria-pressed={mode === option.id}
              disabled={removal.removing}
              onClick={() => {
                if (option.id === mode) return
                setMode(option.id)
                setSelection(undefined)
                setShowAll(false)
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="collections-search downloads-search">
          <Search size={16} aria-hidden="true" />
          <input ref={searchInput} type="text" aria-label="搜索下载" placeholder="搜索歌曲、目录或 BV 号" value={search} onChange={event => setSearch(event.currentTarget.value)} />
          {search && (
            <button
              className="ui-btn ui-btn-ghost"
              type="button"
              aria-label="清除搜索"
              onClick={() => {
                setSearch('')
                searchInput.current?.focus()
              }}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>
      {group && (
        <div className="download-directory-header">
          <button ref={backButton} className="ui-btn ui-btn-ghost" type="button" disabled={removal.removing} onClick={() => changeDirectory()}>
            <ArrowLeft size={16} /> 返回下载目录
          </button>
          <div className="download-directory-title">
            <h3>{group.title}</h3>
            <small>{downloadCount(group)}</small>
          </div>
          {group.type && (
            <div className="downloads-switch" role="group" aria-label="目录显示范围">
              <button className="ui-btn ui-btn-ghost" type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>
                仅看已下载
              </button>
              <button className="ui-btn ui-btn-ghost" type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>
                全部曲目
              </button>
            </div>
          )}
          {showAll && !group.tracks && (
            <p className="batch-message" role="status">
              暂无本地曲目目录，正在显示下载记录
            </p>
          )}
        </div>
      )}
      {!atDirectory && (
        <DownloadSelectionControls
          removal={removal}
          onMatched={() => void refetchDownloads({cancelRefetch: false})}
          actions={
            <>
              {selectedRetries.length > 0 && (
                <button className="collection-flat-button" type="button" disabled={busy || removal.removing || offline.offline} onClick={retrySelected}>
                  重试所选
                </button>
              )}
              {(isAndroid || isIOS) && selectedExports.length > 0 && (
                <button className="collection-flat-button" type="button" disabled={exporting || removal.removing} onClick={() => void exportFiles(selectedExports)}>
                  导出所选
                </button>
              )}
            </>
          }
        />
      )}
      {batch && (
        <div className="batch-message" role="status">
          {busy ? '批量下载中' : '批量下载完成'} · 成功 {batch.completed} / {batch.total} · 跳过 {batch.skipped} · 失败 {batch.failures.length}
          {!!batch.failures.length && (
            <details>
              <summary>查看失败原因</summary>
              {batch.failures.map((failure, index) => (
                <p key={index}>{failure}</p>
              ))}
              <button type="button" className="collection-flat-button" onClick={() => setDiagnostics(true)}>
                下载诊断
              </button>
            </details>
          )}
        </div>
      )}
      {notice && (
        <p className="batch-message" role="status">
          {notice}
        </p>
      )}
      {error && <p className="inline-error">{error}</p>}
      {directories.error && <p className="inline-error">{commandErrorMessage(directories.error, '部分下载目录暂时无法读取')}</p>}
      {downloads.isError ? (
        <div className="download-empty">{commandErrorMessage(downloads.error)}</div>
      ) : loading ? (
        <ListSkeleton label="正在读取下载" />
      ) : visibleList.rows.length ? (
        <div className="download-list" ref={list}>
          {atDirectory &&
            renderedGroups.rows.map(item => (
              <button key={item.id} className="ui-btn download-directory" type="button" onClick={() => changeDirectory(item.id)}>
                <Artwork src={item.coverUrl} fallback={<Folder size={20} aria-hidden="true" />} variant="thumbnail" />
                <span className="download-directory-copy">
                  <strong title={item.title}>{item.title}</strong>
                  <small>
                    {item.type && <span>{item.type}</span>}
                    {item.folder && (
                      <span className="download-folder-badge" title={item.folder}>
                        {item.folder}
                      </span>
                    )}
                    <span>{downloadCount(item)}</span>
                  </small>
                </span>
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            ))}
          {!atDirectory &&
            rendered.rows.map(row => {
              if (row.kind === 'catalog') {
                const track = row.track
                const playable = catalogPlayback.get(track.id)?.[0]
                const title = track.displayTitle || track.title
                return (
                  <article key={`catalog:${track.id}`} className="download-row download-catalog-row" data-offline-unavailable={!playable || undefined}>
                    <Artwork src={track.coverUrl} variant="thumbnail" />
                    <div className="download-copy">
                      <strong title={title}>{title}</strong>
                      <small>
                        {track.artist || track.source.uploaderName || track.source.bvid} · {playable ? '已缓存' : '未下载'}
                      </small>
                    </div>
                    {!removal.selecting && (
                      <div className="row-actions">
                        {playable && (
                          <button className="icon-action" type="button" aria-label={`播放 ${title}`} onClick={() => playLocal(playable)}>
                            <Play size={17} />
                          </button>
                        )}
                        <button className="icon-action" type="button" aria-label={`下载 ${title}`} disabled={offline.offline || busy} onClick={() => chooseDownload([track])}>
                          <Download size={17} />
                        </button>
                      </div>
                    )}
                  </article>
                )
              }
              const item = row.record
              const track = item.track
              const title = downloadTitle(item)
              const completed = item.status === 'completed'
              const canRemove = canRemoveDownload(item)
              const retryable = canRetryDownload(item)
              const status = retryable ? commandErrorMessage(item.errorMessage, statusName[item.status]) : statusName[item.status]
              const detail = downloadFormat(item.targetPath) + ' · ' + formatBytes(item.receivedBytes) + (item.totalBytes ? ' / ' + formatBytes(item.totalBytes) : '')
              const selecting = removal.selecting && canRemove
              // The row only becomes an interactive checkbox in selection mode, so its
              // ARIA role and handlers are supplied conditionally as a props object.
              const selectionProps = selecting
                ? {
                    role: 'checkbox' as const,
                    'aria-checked': removal.ids.has(item.id),
                    tabIndex: 0,
                    onClick: () => removal.toggle(item.id),
                    onKeyDown: (event: ReactKeyboardEvent) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        removal.toggle(item.id)
                      }
                    }
                  }
                : {}
              return (
                <article
                  className="download-row"
                  key={item.id}
                  data-download-selected={(selecting && removal.ids.has(item.id)) || undefined}
                  {...selectionProps}
                  onContextMenu={
                    removal.selecting
                      ? undefined
                      : event => {
                          if (track) showTrackMenu(event, track, undefined, playableTracks)
                        }
                  }
                >
                  <span className={'download-state ' + item.status}>{completed ? <CheckCircle2 /> : retryable ? <TriangleAlert /> : <LoaderCircle className="spin" />}</span>
                  <div className="download-copy">
                    <strong title={title}>{title}</strong>
                    <small title={retryable ? status : item.targetPath}>{retryable ? status + ' · ' + detail : detail + ' · ' + status}</small>
                    {item.totalBytes && item.status === 'downloading' ? <progress aria-label="下载进度" max={item.totalBytes} value={item.receivedBytes} /> : null}
                  </div>
                  <div className="row-actions">
                    {removal.selecting ? (
                      canRemove && <DownloadSelectButton record={item} removal={removal} />
                    ) : (
                      <>
                        {canRemove && (
                          <button type="button" className="icon-action" disabled={Boolean(retrying) || (retryable && offline.offline)} aria-label={completed ? '播放下载的歌曲' : '重新下载'} onClick={() => void act(item)}>
                            {completed ? <Play size={17} /> : <RotateCcw size={17} />}
                          </button>
                        )}
                        {(isIOS || isAndroid) && completed && (
                          <button type="button" className="icon-action" disabled={exporting} aria-label={isAndroid ? '导出到下载目录' : '分享或导出歌曲'} onClick={() => void exportFiles([item])}>
                            {isAndroid ? <FolderOutput size={17} /> : <Share size={17} />}
                          </button>
                        )}
                        {canRemove && (
                          <button type="button" className="icon-action" aria-label="删除下载" title="删除下载" disabled={Boolean(retrying) || removal.removing} onClick={() => removal.request([item])}>
                            <Trash2 size={17} />
                          </button>
                        )}
                        {track && <TrackMenuButton track={track} tracks={playableTracks} />}
                      </>
                    )}
                  </div>
                </article>
              )
            })}
          {visibleList.manualMore ? (
            <div ref={visibleList.tail}>
              <button type="button" className="collection-flat-button" onClick={visibleList.manualMore}>
                加载更多
              </button>
            </div>
          ) : (
            visibleList.more && <div ref={visibleList.tail} className="list-render-tail" aria-hidden="true" />
          )}
        </div>
      ) : (
        <div className="download-empty">
          <Download />
          <h3>{keyword ? '没有匹配的下载' : emptyTitle}</h3>
          {!keyword && !group && <p>在音乐库中点击歌曲右侧的下载按钮。</p>}
        </div>
      )}
      {diagnostics && <DiagnosticsViewer initialArea="download" onClose={() => setDiagnostics(false)} />}
      {removal.pending && (
        <CollectionDialog title="删除下载" onClose={removal.cancel} canClose={removal.canClose} className="download-removal-dialog">
          <DownloadRemovalDetails removal={removal} keepsExportedFiles={isAndroid} />
          <footer>
            <button type="button" className="collection-flat-button" disabled={removal.removing} onClick={removal.cancel}>
              取消
            </button>
            <button type="button" className="collection-primary" disabled={removal.removing} onClick={() => void removal.confirm()}>
              {removal.removing ? '正在删除…' : '删除'}
            </button>
          </footer>
        </CollectionDialog>
      )}
    </section>
  )
}
const formatBytes = (bytes: number) => (bytes < 1024 * 1024 ? (bytes / 1024).toFixed(0) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB')

const downloadFormat = (path: string) => ({m4a: 'M4A', flac: 'FLAC', aac: 'AAC', mp3: 'MP3', wav: 'WAV'})[path.split('.').pop()?.toLowerCase() || ''] || '音频'

const retryDirectory = (item: DownloadRecord) => item.targetPath.replace(/[\\/][^\\/]+$/, '')
