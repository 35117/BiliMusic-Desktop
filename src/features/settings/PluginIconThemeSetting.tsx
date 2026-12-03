import {useId} from 'react'
import {Shapes} from '../../shared/icons'
import {Select} from '../../shared/Select'
import {iconThemeKey} from '../../services/extensionIconTheme'
import {usePluginStore} from '../../services/pluginRegistry'

export function PluginIconThemeSetting({large = false}: Readonly<{large?: boolean}>) {
  const id = useId()
  const snapshot = usePluginStore(state => state.snapshot)
  const busy = usePluginStore(state => state.busy)
  const error = usePluginStore(state => (state.errorSource === 'icon-theme' ? state.error : undefined))
  const choices = snapshot?.installed.flatMap(row =>
    (row.manifest?.contributes?.iconThemes ?? []).map(theme => ({
      selection: {plugin: row.package.id, id: theme.id},
      label: theme.title,
      disabled: !row.trusted || !row.compatible || row.revoked
    }))
  )
  if (!choices?.length) return null
  const preferred = iconThemeKey(snapshot?.selectedIconTheme)
  const value = choices.some(choice => !choice.disabled && iconThemeKey(choice.selection) === preferred) ? preferred : ''

  return (
    <div className={large ? 'large-setting-row plugin-theme-setting plugin-icon-theme-setting' : 'settings-card plugin-theme-setting plugin-icon-theme-setting'}>
      {!large && (
        <div className="settings-icon">
          <Shapes aria-hidden="true" />
        </div>
      )}
      <label htmlFor={id}>图标风格</label>
      <Select
        id={id}
        label="图标风格"
        wrapLabels
        data-focus="settings-icon-theme"
        value={value}
        disabled={Boolean(busy)}
        onChange={key => {
          const match = choices.find(choice => iconThemeKey(choice.selection) === key)
          if (!key || (match && !match.disabled)) void usePluginStore.getState().selectIconTheme(match?.selection ?? null)
        }}
        options={[{value: '', label: '默认'}, ...choices.map(({selection, label, disabled}) => ({value: iconThemeKey(selection), label, disabled}))]}
      />
      {error && (
        <small className="plugin-theme-error" role="alert">
          {error}
        </small>
      )}
    </div>
  )
}
