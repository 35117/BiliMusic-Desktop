import {PluginAppearanceDisclosure} from './PluginAppearanceDisclosure'
import {Palette} from '../../shared/icons'
import {usePluginStore} from '../../services/pluginRegistry'
import {useDesktopExtensions} from '../plugins/host'
import {isPureTheme, requestExtensionTheme, themeDeclarations} from '../plugins/theme'

export function PluginThemeSetting({large = false}: Readonly<{large?: boolean}>) {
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

  const value = selected ? `${selected.plugin}:${selected.id}` : ''
  return (
    <PluginAppearanceDisclosure
      large={large}
      icon={<Palette aria-hidden="true" />}
      title="插件主题"
      focus="settings-plugin-theme"
      value={choices.some(choice => choice.key === value && !choice.disabled) ? value : ''}
      busy={Boolean(busy)}
      error={error}
      onChange={key => void change(key)}
      options={[{value: '', label: '默认'}, ...choices.map(({theme, key, disabled}) => ({value: key, label: theme.title, disabled}))]}
    />
  )
}
