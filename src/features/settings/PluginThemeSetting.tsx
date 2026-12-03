import {Select} from '../../shared/Select'
import {useId} from 'react'
import {Palette} from '../../shared/icons'
import {usePluginStore} from '../../services/pluginRegistry'
import {useDesktopExtensions} from '../plugins/host'
import {isPureTheme, requestExtensionTheme, themeDeclarations} from '../plugins/theme'

export function PluginThemeSetting({large = false}: Readonly<{large?: boolean}>) {
  const id = useId()
  const installed = usePluginStore(state => state.snapshot?.installed)
  const busy = usePluginStore(state => state.busy)
  const error = usePluginStore(state => (state.errorSource === 'theme' ? state.error : undefined))
  const selected = useDesktopExtensions(state => state.selectedTheme)
  const choices =
    installed?.flatMap(row =>
      themeDeclarations(row.manifest?.contributes?.themes).map(theme => ({
        key: `${row.package.id}:${theme.id}`,
        theme,
        row,
        disabled: !row.trusted || !row.compatible || row.revoked
      }))
    ) ?? []
  if (!choices.length) return null

  async function change(key: string) {
    const store = usePluginStore.getState()
    if (!key) {
      if (await store.resetTheme()) requestExtensionTheme()
      return
    }
    const choice = choices.find(item => item.key === key)
    if (!choice || choice.disabled) return
    const {row, theme} = choice
    if (!row.enabled || (row.manifest && isPureTheme(row.manifest))) {
      if (!(await store.setEnabled(row.package.id, true, 'theme'))) return
    }
    requestExtensionTheme({plugin: row.package.id, themeId: theme.id})
  }

  return (
    <div className={large ? 'large-setting-row plugin-theme-setting' : 'settings-card plugin-theme-setting'}>
      {!large && (
        <div className="settings-icon">
          <Palette aria-hidden="true" />
        </div>
      )}
      <label htmlFor={id}>插件主题</label>
      <Select
        id={id}
        label="插件主题"
        data-focus="settings-plugin-theme"
        value={selected ? `${selected.plugin}:${selected.id}` : ''}
        disabled={Boolean(busy)}
        onChange={key => void change(key)}
        options={[{value: '', label: '默认'}, ...choices.map(({theme, key, disabled}) => ({value: key, label: theme.title, disabled}))]}
      />
      {error && (
        <small className="plugin-theme-error" role="alert">
          {error}
        </small>
      )}
    </div>
  )
}
