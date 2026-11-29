import {useEffect, useRef, useState, type ReactNode} from 'react'
import {ChevronRight, Puzzle, RefreshCw, Search, X} from 'lucide-react'
import {EXTENSIONS, useExtensionPreferences} from '../../services/extensions'
import {isPluginActive, matchingPlugins, officialPluginId, pluginReleases, usePluginStore, type InstalledPlugin, type PluginCategory, type PluginEntry, type PluginSnapshot, type PluginStats} from '../../services/pluginRegistry'
import {ExtensionDailyPreview} from './ExtensionDailyPreview'
import {PluginCommunityLine, PluginDetails, PluginIcon, PluginRatingSelector} from './PluginDetails'
import './extensions-settings.css'

const categories = [
  {id: 'all', name: '全部'},
  {id: 'recommendation', name: '推荐'},
  {id: 'hot-search', name: '热搜'},
  {id: 'theme', name: '外观'}
] as const
const marketMessages = {
  online: '',
  cached: '正在显示上次加载的目录',
  expired: '插件目录已过期，请刷新后再安装或更新',
  unavailable: '暂时无法连接插件市场',
  unconfigured: '此版本尚未连接插件市场'
}

export function ExtensionSettingsEntry({onOpen}: {readonly onOpen: () => void}) {
  return (
    <button type="button" className="extension-settings-entry" data-focus="settings-extensions" onClick={onOpen}>
      <span className="extension-entry-icon">
        <Puzzle aria-hidden="true" />
      </span>
      <strong>插件</strong>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  )
}

export function ExtensionsSettings({pluginId, onOpenPlugin, onPreviewOpen}: Readonly<{pluginId?: string; onOpenPlugin: (id: string, origin: HTMLButtonElement) => void; onPreviewOpen?: () => void}>) {
  const snapshot = usePluginStore(state => state.snapshot)
  const stats = usePluginStore(state => state.stats)
  const busy = usePluginStore(state => state.busy)
  const error = usePluginStore(state => state.error)
  const legacy = useExtensionPreferences(state => state.enabledIds)
  const [tab, setTab] = useState<'market' | 'installed'>('market')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<PluginCategory | 'all'>('all')
  const entries = matchingPlugins(snapshot?.catalog, query, category)
  const legacyEntries = EXTENSIONS.flatMap(extension => {
    const id = officialPluginId(extension.id)
    if (!id || !legacy.includes(extension.id) || snapshot?.installed.some(plugin => plugin.package.id === id)) return []
    const published = snapshot?.catalog?.plugins.find(entry => entry.id === id)
    const entry: PluginEntry = published ?? {
      id,
      name: extension.title,
      description: `在搜索首页显示${extension.title}。`,
      author: 'bilimusic',
      category: extension.group,
      keywords: [],
      screenshots: [],
      releases: []
    }
    return [{extension, entry}]
  })
  const hasInstalled = Boolean(snapshot?.installed.length || legacyEntries.length)
  const marketStatus = snapshot?.status
  const {refresh} = usePluginStore.getState()
  const selectTab = (next: typeof tab) => {
    setTab(next)
    usePluginStore.setState({error: undefined})
  }
  const openPlugin = (id: string, origin: HTMLButtonElement) => {
    if (!busy) usePluginStore.setState({error: undefined})
    onOpenPlugin(id, origin)
  }

  useEffect(() => {
    void refresh()
  }, [refresh])

  const row = (entry: PluginEntry, installed?: InstalledPlugin, legacyEnabled = false) => (
    <li className="plugin-entry" key={entry.id}>
      <button type="button" className="plugin-entry-main" id={pluginRowId(entry.id)} data-focus={pluginRowId(entry.id)} aria-label={`${entry.name}，插件详情`} onClick={event => openPlugin(entry.id, event.currentTarget)}>
        <PluginIcon entry={entry} />
        <span className="plugin-card-copy">
          <strong>{entry.name}</strong>
          <span className="plugin-author">{pluginAuthor(entry, snapshot)}</span>
          <span className="plugin-description">{entry.description}</span>
          {stats?.available && !legacyEnabled && <PluginCommunityLine id={entry.id} stats={stats} />}
        </span>
        {(installed || legacyEnabled) && (
          <span className="plugin-status" data-active={legacyEnabled || isPluginActive(installed)}>
            {legacyEnabled ? '旧版已启用' : installedStatus(installed)}
          </span>
        )}
        <ChevronRight aria-hidden="true" className="plugin-entry-chevron" size={18} />
      </button>
    </li>
  )

  if (pluginId) {
    const installed = snapshot?.installed.find(item => item.package.id === pluginId)
    const published = snapshot?.catalog?.plugins.find(entry => entry.id === pluginId)
    const legacy = legacyEntries.find(item => item.entry.id === pluginId)
    const entry = published ?? installed?.entry ?? legacy?.entry
    return (
      <section className="extension-settings" aria-label="插件详情">
        {entry ? <PluginDetailPage key={pluginId} entry={entry} installed={installed} snapshot={snapshot} stats={stats} busy={busy} error={error} legacy={legacy?.extension} onPreviewOpen={onPreviewOpen} /> : <PluginEmpty>此插件已不在当前目录</PluginEmpty>}
      </section>
    )
  }

  return (
    <section className="extension-settings" aria-label="插件">
      <div className="plugin-toolbar">
        <div className="plugin-tabs" role="group" aria-label="插件页面">
          <button type="button" data-focus="plugin-tab-market" aria-pressed={tab === 'market'} onClick={() => selectTab('market')}>
            插件市场
          </button>
          <button type="button" id="plugin-tab-installed" data-focus="plugin-tab-installed" aria-pressed={tab === 'installed'} onClick={() => selectTab('installed')}>
            已安装
          </button>
        </div>
        <button type="button" className="plugin-refresh" data-focus="plugin-refresh" aria-label="刷新插件目录" title="刷新插件目录" disabled={Boolean(busy)} onClick={() => void refresh()}>
          <RefreshCw size={17} aria-hidden="true" />
        </button>
      </div>
      {tab === 'market' && (
        <>
          <div className="plugin-search">
            <Search size={18} aria-hidden="true" />
            <input type="search" data-focus="plugin-search" aria-label="搜索插件" placeholder="搜索插件名称、作者或关键词" value={query} onChange={event => setQuery(event.currentTarget.value)} />
            {query && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={event => {
                  event.currentTarget.parentElement?.querySelector('input')?.focus()
                  setQuery('')
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
          {Boolean(snapshot?.catalog?.plugins.length) && (
            <div className="plugin-categories" role="group" aria-label="插件分类">
              {categories.map(item => (
                <button key={item.id} type="button" aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>
                  {item.name}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {error && (
        <p className="plugin-message plugin-error" role="alert">
          {error}
        </p>
      )}
      {tab === 'market' ? (
        <>
          {busy === 'initial' || busy === 'refresh' ? (
            <p className="plugin-message" role="status">
              正在读取插件目录…
            </p>
          ) : (
            marketStatus &&
            marketMessages[marketStatus] && (
              <p className="plugin-message" role="status">
                {marketMessages[marketStatus]}
              </p>
            )
          )}
          {entries.length ? (
            <ul className="plugin-list">
              {entries.map(entry =>
                row(
                  entry,
                  snapshot?.installed.find(plugin => plugin.package.id === entry.id)
                )
              )}
            </ul>
          ) : !busy && snapshot?.catalog ? (
            <PluginEmpty>没有找到符合条件的插件</PluginEmpty>
          ) : null}
        </>
      ) : hasInstalled ? (
        <ul className="plugin-list">
          {snapshot?.installed.map(plugin => row(plugin.entry, plugin))}
          {legacyEntries.map(({entry}) => row(entry, undefined, true))}
        </ul>
      ) : !busy ? (
        <PluginEmpty
          action={
            <button type="button" className="plugin-primary" onClick={() => selectTab('market')}>
              前往插件市场
            </button>
          }
        >
          还没有安装插件
        </PluginEmpty>
      ) : null}
    </section>
  )
}

const pluginRowId = (id: string) => `plugin-row-${id}`

function pluginAuthor(entry: PluginEntry, snapshot?: PluginSnapshot) {
  return snapshot?.catalog?.authors.find(author => author.id === entry.author)?.name ?? (entry.author === 'bilimusic' ? 'BiliMusic' : entry.author)
}

function installedStatus(installed?: InstalledPlugin) {
  if (!installed) return ''
  if (installed.revoked) return '已撤回'
  if (!installed.trusted) return '待验证'
  if (!installed.compatible) return '当前设备不兼容'
  return installed.enabled ? '已启用' : '已停用'
}

function PluginDetailPage({entry, installed, snapshot, stats, busy, error, legacy, onPreviewOpen}: Readonly<{entry: PluginEntry; installed?: InstalledPlugin; snapshot?: PluginSnapshot; stats?: PluginStats; busy?: string; error?: string; legacy?: (typeof EXTENSIONS)[number]; onPreviewOpen?: () => void}>) {
  const [confirmRemove, setConfirmRemove] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  const published = snapshot?.catalog?.plugins.find(plugin => plugin.id === entry.id)
  const releases = snapshot && published && pluginReleases(snapshot, published, installed)
  const target = releases?.installable
  const ready = snapshot?.status === 'online' || snapshot?.status === 'cached'
  const release = target ?? installed?.entry.releases[0] ?? releases?.latest
  const repair = installed && !installed.trusted && target?.version === installed.package.version
  const reviewPermissions = Boolean(target?.permissions.length && !installed)
  const active = Boolean(legacy) || isPluginActive(installed)
  const status = installedStatus(installed) || (legacy ? '旧版已启用' : releases?.latest && !target ? '当前设备或应用版本不兼容' : !releases?.latest ? '暂无可用版本' : '')
  const {install, setEnabled, uninstall, rate} = usePluginStore.getState()

  const focusAfterAction = (previous: HTMLElement) => {
    requestAnimationFrame(() => {
      if (document.activeElement !== previous && document.activeElement !== document.body) return
      const next = actions.current?.querySelector<HTMLElement>('button:not([disabled])')
      next?.focus({preventScroll: true})
    })
  }

  return (
    <article className="plugin-detail">
      <div className="plugin-detail-intro">
        <PluginIcon entry={entry} />
        <div className="plugin-detail-identity">
          <h2 id="plugin-detail-title" tabIndex={-1}>
            {entry.name}
          </h2>
          <p className="plugin-author">{pluginAuthor(entry, snapshot)}</p>
          {stats?.available && <PluginCommunityLine id={entry.id} stats={stats} />}
        </div>
      </div>
      <p className="plugin-detail-description">{entry.description}</p>
      {reviewPermissions && (ready || busy === entry.id) && <p className="plugin-permission-note">安装后将通过 BiliMusic 读取已登录账号的推荐数据。</p>}
      {error && (
        <p className="plugin-message plugin-error" role="alert">
          {error}
        </p>
      )}
      {!ready && snapshot && marketMessages[snapshot.status] && (
        <p className="plugin-message" role="status">
          {marketMessages[snapshot.status]}
        </p>
      )}
      <div className="plugin-detail-actions" ref={actions}>
        {target && ready && (
          <button
            className="plugin-primary"
            type="button"
            data-focus={`plugin-install-${entry.id}`}
            disabled={Boolean(busy)}
            onClick={event => {
              const previous = event.currentTarget
              void install(entry.id, target.version).then(installed => {
                if (!installed) return
                const old = EXTENSIONS.find(extension => officialPluginId(extension.id) === entry.id)
                if (old) useExtensionPreferences.getState().setEnabled(old.id, false)
                focusAfterAction(previous)
              })
            }}
          >
            {busy === entry.id ? (repair ? '重新安装中…' : installed ? '更新中…' : '安装中…') : installed?.revoked ? '恢复可用版本' : repair ? '重新安装' : installed ? '更新' : reviewPermissions ? '确认安装' : '安装'}
          </button>
        )}
        {installed && (
          <>
            <button type="button" data-focus={`plugin-enable-${entry.id}`} disabled={Boolean(busy) || (!installed.enabled && (installed.revoked || !installed.compatible || !installed.trusted))} onClick={() => void setEnabled(entry.id, !installed.enabled)}>
              {installed.enabled ? '停用' : '启用'}
            </button>
            <button
              type="button"
              className="plugin-danger"
              data-focus={`plugin-remove-${entry.id}`}
              disabled={Boolean(busy)}
              onClick={event => {
                if (!confirmRemove) {
                  setConfirmRemove(true)
                  return
                }
                const previous = event.currentTarget
                void uninstall(entry.id).then(removed => {
                  if (!removed) return
                  setConfirmRemove(false)
                  focusAfterAction(previous)
                })
              }}
            >
              {confirmRemove ? '确认卸载' : '卸载'}
            </button>
            {confirmRemove && (
              <button type="button" disabled={Boolean(busy)} onClick={() => setConfirmRemove(false)}>
                取消
              </button>
            )}
          </>
        )}
        {legacy && (
          <button type="button" disabled={Boolean(busy)} onClick={() => useExtensionPreferences.getState().setEnabled(legacy.id, false)}>
            停用
          </button>
        )}
        {status && (
          <span className="plugin-status" data-active={active}>
            {status}
          </span>
        )}
      </div>
      {entry.id === 'bilimusic.daily' && <ExtensionDailyPreview open enabled={active} onOpen={onPreviewOpen} />}
      {installed?.trusted && installed.compatible && !installed.revoked && <PluginRatingSelector name={entry.name} score={stats?.myRatings[entry.id] ?? 0} disabled={Boolean(busy)} pending={busy === `rate:${entry.id}`} onRate={score => void rate(entry.id, score)} />}
      <PluginDetails entry={entry} release={release} platform={snapshot?.platform} />
    </article>
  )
}

function PluginEmpty({children, action}: Readonly<{children: ReactNode; action?: ReactNode}>) {
  return (
    <div className="plugin-empty">
      <Puzzle size={24} aria-hidden="true" />
      <p>{children}</p>
      {action}
    </div>
  )
}
