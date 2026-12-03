import {useEffect, useState} from 'react'
import type {IconThemeDocument} from '../../../packages/plugin-sdk/theme.mjs'
import {Heart, Home, ListMusic, Shapes} from '../../shared/icons'
import {iconThemeKey, readExtensionIconTheme, type IconThemeSource} from '../../services/extensionIconTheme'
import {usePluginStore} from '../../services/pluginRegistry'
import {PluginAppearanceDisclosure} from './PluginAppearanceDisclosure'

function IconThemePreview({source}: Readonly<{source?: IconThemeSource}>) {
  const [theme, setTheme] = useState<IconThemeDocument>()
  const {plugin, id, version} = source ?? {}
  useEffect(() => {
    if (!plugin || !id || !version) return
    let current = true
    async function readPreview(source: IconThemeSource) {
      const document = await readExtensionIconTheme(source, true).catch(() => undefined)
      if (current && document) setTheme(document)
    }
    void readPreview({plugin, id, version})
    return () => {
      current = false
    }
  }, [plugin, id, version])

  if (source && !theme) return null
  return (
    <span className="plugin-appearance-preview" aria-hidden="true">
      <Home theme={theme ?? null} size={18} />
      <ListMusic theme={theme ?? null} size={18} />
      <Heart theme={theme ?? null} size={18} />
    </span>
  )
}

export function PluginIconThemeSetting({large = false}: Readonly<{large?: boolean}>) {
  const snapshot = usePluginStore(state => state.snapshot)
  const busy = usePluginStore(state => state.busy)
  const error = usePluginStore(state => (state.errorSource === 'icon-theme' ? state.error : undefined))
  const choices = snapshot?.installed.flatMap(row =>
    (row.manifest?.contributes?.iconThemes ?? []).map(theme => ({
      selection: {plugin: row.package.id, id: theme.id},
      version: row.package.version,
      label: theme.title,
      disabled: !row.trusted || !row.compatible || row.revoked
    }))
  )
  if (!choices?.length) return null
  const preferred = iconThemeKey(snapshot?.selectedIconTheme)
  const value = choices.some(choice => !choice.disabled && iconThemeKey(choice.selection) === preferred) ? preferred : ''

  return (
    <PluginAppearanceDisclosure
      large={large}
      icon={<Shapes aria-hidden="true" />}
      title="图标风格"
      focus="settings-icon-theme"
      value={value}
      busy={Boolean(busy)}
      error={error}
      onChange={key => {
        const match = choices.find(choice => iconThemeKey(choice.selection) === key)
        if (!key || (match && !match.disabled)) void usePluginStore.getState().selectIconTheme(match?.selection ?? null)
      }}
      options={[
        {value: '', label: '默认', preview: <IconThemePreview />},
        ...choices.map(({selection, version, label, disabled}) => ({
          value: iconThemeKey(selection),
          label,
          disabled,
          preview: disabled ? undefined : <IconThemePreview key={`${iconThemeKey(selection)}:${version}`} source={{...selection, version}} />
        }))
      ]}
    />
  )
}
