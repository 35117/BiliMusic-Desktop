import {useState} from 'react'
import {ArrowDownToLine, Flame, Music2, Palette, Puzzle, Star} from 'lucide-react'
import {formatPlayCount} from '../../shared/count'
import {pluginPermissionLabel, type PluginEntry, type PluginPlatform, type PluginRelease, type PluginStats} from '../../services/pluginRegistry'
import {useDesktopExtensions} from '../plugins/host'
import {themeDeclarations, THEME_SELECTION_EVENT} from '../plugins/theme'
import {PluginConfiguration} from './PluginConfiguration'

const platformLabels: Record<PluginPlatform, string> = {
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  ios: 'iOS',
  android: 'Android',
  car: '车机／TV',
  harmony: '鸿蒙'
}
const categoryIcons = {
  'theme': Palette,
  'recommendation': Music2,
  'hot-search': Flame
} as const

export function PluginCommunityLine({id, stats}: Readonly<{id: string; stats: PluginStats}>) {
  const rating = stats.ratings[id]
  const downloads = formatPlayCount(stats.counts[id] ?? 0)
  const average = rating?.count ? rating.average.toFixed(1) : undefined
  return (
    <span className="plugin-community">
      <span className="plugin-metric plugin-metric-rating" data-rated={Boolean(average)} title={average ? `平均 ${average} 分，${formatPlayCount(rating.count)} 份评分` : undefined}>
        <Star size={14} strokeWidth={1.7} aria-hidden="true" />
        {average ? (
          <>
            <b>{average}</b>
            <span>{formatPlayCount(rating.count)} 份</span>
          </>
        ) : (
          '暂无评分'
        )}
      </span>
      <span className="plugin-metric plugin-metric-downloads">
        <ArrowDownToLine size={14} strokeWidth={1.65} aria-hidden="true" />
        <b>{downloads}</b>
        <span>次下载</span>
      </span>
    </span>
  )
}

export function PluginRatingSelector({name, score, disabled, pending, onRate}: Readonly<{name: string; score: number; disabled: boolean; pending: boolean; onRate: (score: number) => void}>) {
  const [hovered, setHovered] = useState(0)
  return (
    <section className="plugin-section plugin-rating">
      <div className="plugin-rating-heading">
        <h3>我的评分</h3>
        {score > 0 && <span role="status">已评 {score} 星</span>}
      </div>
      <div className="plugin-stars" role="group" aria-label={`为${name}评分`} aria-busy={pending} onPointerLeave={() => setHovered(0)}>
        {[1, 2, 3, 4, 5].map(value => (
          <button
            key={value}
            type="button"
            title={`${value} 星`}
            aria-label={`评为 ${value} 星`}
            aria-pressed={score === value}
            data-filled={value <= (hovered || score)}
            disabled={disabled}
            onPointerEnter={event => {
              if (event.pointerType === 'mouse') setHovered(value)
            }}
            onClick={() => onRate(value)}
          >
            <Star size={20} strokeWidth={1.65} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  )
}

export function PluginDetails({entry, release, platform}: Readonly<{entry: PluginEntry; release?: PluginRelease; platform?: PluginPlatform}>) {
  return (
    <>
      <PluginThemeChoices plugin={entry.id} />
      <PluginConfiguration plugin={entry.id} />
      {(entry.screenshots?.length ?? 0) > 0 && (
        <section className="plugin-section">
          <h3>预览</h3>
          <div className="plugin-screenshots">
            {entry.screenshots.map((asset, index) => (
              <PluginImage key={asset} asset={asset} alt={`${entry.name}预览 ${index + 1}`} />
            ))}
          </div>
        </section>
      )}
      {release && release.changelog.length > 0 && (
        <section className="plugin-section plugin-changes">
          <h3>更新记录</h3>
          <div className="plugin-release-note">
            <strong>{release.version}</strong>
            <ul>
              {release.changelog.map((change, index) => (
                <li key={index}>{change}</li>
              ))}
            </ul>
          </div>
        </section>
      )}
      <section className="plugin-section">
        <h3>插件信息</h3>
        <dl className="plugin-meta">
          {release && (
            <>
              <div>
                <dt>适用平台</dt>
                <dd>{release.platforms.map(item => platformLabels[item]).join('、')}</dd>
              </div>
              <div>
                <dt>应用版本</dt>
                <dd>{release.minAppVersion} 及以上</dd>
              </div>
              {release.minWebView && (
                <div>
                  <dt>页面 WebView</dt>
                  <dd>
                    {release.platforms
                      .flatMap(item => {
                        const minimum = release.minWebView?.[item]
                        return minimum ? [`${platformLabels[item]} ${minimum}+`] : []
                      })
                      .join('、')}
                  </dd>
                </div>
              )}
              {platform && !release.platforms.includes(platform) && (
                <div>
                  <dt>当前设备</dt>
                  <dd>{platformLabels[platform]}</dd>
                </div>
              )}
              <div>
                <dt>权限</dt>
                <dd>{release.permissions.length ? release.permissions.map(pluginPermissionLabel).join('、') : '无额外权限'}</dd>
              </div>
            </>
          )}
          <div>
            <dt>插件 ID</dt>
            <dd>{entry.id}</dd>
          </div>
        </dl>
      </section>
    </>
  )
}

function PluginThemeChoices({plugin}: Readonly<{plugin: string}>) {
  const declarations = useDesktopExtensions(state => state.extensions.find(({manifest}) => manifest.id === plugin)?.manifest.contributes?.themes)
  const selected = useDesktopExtensions(state => (state.selectedTheme?.plugin === plugin ? state.selectedTheme.id : undefined))
  const choices = themeDeclarations(declarations)
  if (!choices.length) return null
  return (
    <section className="plugin-section">
      <h3>外观</h3>
      <div className="theme-options" role="group" aria-label="插件主题">
        {choices.map(theme => (
          <button key={theme.id} type="button" aria-pressed={selected === theme.id} className={selected === theme.id ? 'selected' : undefined} onClick={() => window.dispatchEvent(new CustomEvent(THEME_SELECTION_EVENT, {detail: {plugin, themeId: theme.id}}))}>
            {theme.title}
          </button>
        ))}
      </div>
    </section>
  )
}

export function PluginIcon({entry}: Readonly<{entry: PluginEntry}>) {
  const Icon = categoryIcons[entry.category as keyof typeof categoryIcons] ?? Puzzle
  return (
    <span className="plugin-icon" data-category={entry.category}>
      <Icon size={21} aria-hidden="true" />
      {entry.icon && <PluginImage key={entry.icon} asset={entry.icon} alt="" />}
    </span>
  )
}

const assetOrigins = ['https://bilimusic.cn/plugin-registry/', 'https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/']
function PluginImage({asset, alt}: Readonly<{asset: string; alt: string}>) {
  const [originIndex, setOrigin] = useState(0)
  const origin = assetOrigins[originIndex]
  if (!origin) return null
  return <img src={origin + asset} alt={alt} loading="lazy" decoding="async" onError={() => setOrigin(index => index + 1)} />
}
