import {useEffect, useState, type ReactNode} from 'react'
import {ChevronRight, Puzzle, RefreshCw, Search, X} from 'lucide-react'
import {EXTENSIONS, useExtensionPreferences} from '../../services/extensions'
import {isPluginActive, matchingPlugins, officialPluginId, pluginReleases, usePluginStore, type InstalledPlugin, type PluginCategory, type PluginEntry} from '../../services/pluginRegistry'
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

export function ExtensionsSettings({onPreviewOpen}: {readonly onPreviewOpen?: () => void}) {
  const snapshot = usePluginStore(state => state.snapshot)
  const stats = usePluginStore(state => state.stats)
  const busy = usePluginStore(state => state.busy)
  const error = usePluginStore(state => state.error)
  const legacy = useExtensionPreferences(state => state.enabledIds)
  const [tab, setTab] = useState<'market' | 'installed'>('market')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<PluginCategory | 'all'>('all')
  const [open, setOpen] = useState<string>()
  const [remove, setRemove] = useState<string>()
  const entries = matchingPlugins(snapshot?.catalog, query, category)
  const legacyOnly = EXTENSIONS.filter(extension => legacy.includes(extension.id) && !snapshot?.installed.some(plugin => plugin.package.id === officialPluginId(extension.id)))
  const hasInstalled = Boolean(snapshot?.installed.length || legacyOnly.length)
  const marketStatus = snapshot?.status
  const ready = marketStatus === 'online' || marketStatus === 'cached'
  const {refresh, install, setEnabled, uninstall, rate} = usePluginStore.getState()
  const selectTab = (next: typeof tab) => {
    if (tab === next) return
    setTab(next)
    setOpen(undefined)
    setRemove(undefined)
    usePluginStore.setState({error: undefined})
  }
  const installRelease = async (id: string, version: string) => {
    const focus = document.activeElement
    if (await install(id, version)) {
      const old = EXTENSIONS.find(extension => officialPluginId(extension.id) === id)
      if (old) useExtensionPreferences.getState().setEnabled(old.id, false)
      restorePluginFocus(focus, `plugin-row-${id}`)
    }
  }

  useEffect(() => {
    void refresh()
  }, [refresh])

  function renderEntry(entry: PluginEntry, installed?: InstalledPlugin) {
    if (!snapshot) return null
    const published = snapshot.catalog?.plugins.find(item => item.id === entry.id)
    const releases = published ? pluginReleases(snapshot, published, installed) : undefined
    const target = releases?.installable
    const detail = target ?? (installed ? installed.entry.releases[0] : (releases?.latest ?? entry.releases[0]))
    const author = snapshot.catalog?.authors.find(author => author.id === entry.author)?.name ?? entry.author
    const loading = busy === entry.id
    const available = Boolean(ready && target)
    const detailId = `plugin-detail-${entry.id}`
    const expanded = open === entry.id
    const updating = Boolean(installed && target)
    const reviewPermissions = !installed && Boolean(target?.permissions.length)
    const status = installed ? (installed.revoked ? '已撤回' : !installed.trusted ? '待验证' : !installed.compatible ? '当前设备不兼容' : installed.enabled ? '已启用' : '已停用') : releases?.latest && !target ? '当前设备或应用版本不兼容' : !releases?.latest ? '暂无可用版本' : ''
    return (
      <li className="plugin-entry" key={entry.id}>
        <div className="plugin-row">
          <button
            type="button"
            className="plugin-entry-main"
            id={`plugin-row-${entry.id}`}
            data-focus={detailId}
            onClick={() => {
              setOpen(expanded ? undefined : entry.id)
              setRemove(undefined)
            }}
            aria-expanded={expanded}
            aria-controls={expanded ? detailId : undefined}
          >
            <PluginIcon entry={entry} />
            <span className="plugin-card-copy">
              <strong>{entry.name}</strong>
              <small>{author}</small>
              <span className="plugin-description">{entry.description}</span>
              {stats?.available && <PluginCommunityLine id={entry.id} stats={stats} />}
            </span>
            <ChevronRight aria-hidden="true" className="plugin-entry-chevron" size={16} />
          </button>
          <div className="plugin-row-actions">
            {(available || loading) && target ? (
              <button
                className="plugin-primary"
                type="button"
                data-focus={`plugin-install-${entry.id}`}
                disabled={Boolean(busy)}
                aria-expanded={reviewPermissions ? expanded : undefined}
                onClick={() => {
                  if (reviewPermissions) setOpen(expanded ? undefined : entry.id)
                  else void installRelease(entry.id, target.version)
                }}
              >
                {loading ? (updating ? '更新中…' : '安装中…') : reviewPermissions ? '查看权限' : installed?.revoked ? '恢复可用版本' : updating ? '更新' : '安装'}
              </button>
            ) : status ? (
              <small className="plugin-status" data-active={isPluginActive(installed)}>
                {status}
              </small>
            ) : null}
          </div>
        </div>
        {expanded && (
          <div className="plugin-expanded" id={detailId}>
            <PluginDetails entry={entry} release={detail} platform={snapshot.platform} />
            {entry.id === 'bilimusic.daily' && <ExtensionDailyPreview open enabled={isPluginActive(installed)} onOpen={onPreviewOpen} />}
            {installed?.trusted && installed.compatible && !installed.revoked && <PluginRatingSelector name={entry.name} score={stats?.myRatings[entry.id] ?? 0} disabled={Boolean(busy)} pending={busy === `rate:${entry.id}`} onRate={score => void rate(entry.id, score)} />}
            {reviewPermissions && available && target && (
              <button className="plugin-primary" type="button" data-focus={`plugin-confirm-${entry.id}`} disabled={Boolean(busy)} onClick={() => void installRelease(entry.id, target.version)}>
                {loading ? '安装中…' : '确认安装'}
              </button>
            )}
            {installed && tab === 'installed' && (
              <div className="plugin-detail-actions">
                <button type="button" data-focus={`plugin-enable-${entry.id}`} disabled={Boolean(busy) || (!installed.enabled && (installed.revoked || !installed.compatible || !installed.trusted))} onClick={() => void setEnabled(entry.id, !installed.enabled)}>
                  {installed.enabled ? '停用' : '启用'}
                </button>
                <button
                  type="button"
                  className="plugin-danger"
                  data-focus={`plugin-remove-${entry.id}`}
                  disabled={Boolean(busy)}
                  onClick={async event => {
                    if (remove === entry.id) {
                      const focus = event.currentTarget
                      if (await uninstall(entry.id)) restorePluginFocus(focus, 'plugin-tab-installed')
                    } else setRemove(entry.id)
                  }}
                >
                  {remove === entry.id ? '确认卸载' : '卸载'}
                </button>
                {remove === entry.id && (
                  <button type="button" onClick={() => setRemove(undefined)}>
                    取消
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </li>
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
                renderEntry(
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
        <>
          {Boolean(snapshot?.installed.length) && <ul className="plugin-list">{snapshot?.installed.map(plugin => renderEntry(plugin.entry, plugin))}</ul>}
          {legacyOnly.length > 0 && (
            <div className="plugin-legacy">
              <h2>旧版已启用</h2>
              <ul className="plugin-list">
                {legacyOnly.map(extension => {
                  const id = officialPluginId(extension.id)
                  const entry = snapshot?.catalog?.plugins.find(item => item.id === id)
                  const target = entry && snapshot && pluginReleases(snapshot, entry).installable
                  return (
                    <li className="plugin-entry" key={extension.id}>
                      <div className="plugin-row plugin-legacy-row">
                        <strong>{extension.title}</strong>
                        <div className="plugin-detail-actions">
                          {ready && id && target && (
                            <button type="button" disabled={Boolean(busy)} onClick={() => void installRelease(id, target.version)}>
                              {busy === id ? '安装中…' : '安装插件'}
                            </button>
                          )}
                          <button type="button" disabled={Boolean(busy)} onClick={() => useExtensionPreferences.getState().setEnabled(extension.id, false)}>
                            停用
                          </button>
                        </div>
                      </div>
                      {extension.id === 'daily' && <ExtensionDailyPreview open enabled onOpen={onPreviewOpen} />}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </>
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

function restorePluginFocus(previous: Element | null, targetId: string) {
  requestAnimationFrame(() => {
    if (!previous || document.activeElement === previous || document.activeElement === document.body) {
      document.getElementById(targetId)?.focus({preventScroll: true})
    }
  })
}

function PluginEmpty({children, action}: {children: ReactNode; action?: ReactNode}) {
  return (
    <div className="plugin-empty">
      <Puzzle size={24} aria-hidden="true" />
      <p>{children}</p>
      {action}
    </div>
  )
}
