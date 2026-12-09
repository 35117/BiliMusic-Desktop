import {useState} from 'react'
import {AudioLines} from '../../shared/icons'
import {useLoudnessSettings, setLoudnessMode, type LoudnessMode} from '../../services/loudness'
import {applyLoudnessSetting} from '../player/playerStore'
import {commandErrorMessage} from '../../services/userErrors'

const modes = [
  {mode: 'off', label: '关闭', description: '保持视频原本音量'},
  {mode: 'global', label: '标准', description: '对齐统一响度标准，跨歌单混播最一致'},
  {mode: 'local', label: '动态', description: '随近期播放轨迹自适应过渡，保留更自然响度'}
] as const

export function LoudnessSettings({large = false}: {readonly large?: boolean}) {
  const mode = useLoudnessSettings(state => state.mode)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const select = async (next: LoudnessMode) => {
    if (busy || (next === mode && !error)) return
    setBusy(true)
    setError('')
    try {
      setLoudnessMode(next)
      await applyLoudnessSetting()
    } catch (cause) {
      setError(commandErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-card loudness-mode-setting">
      <div className="settings-icon">
        <AudioLines />
      </div>
      <div>
        <strong id="loudness-label">响度均衡</strong>
        <small>{modes.find(option => option.mode === mode)?.description}</small>
        {error && <small role="alert">{error}</small>}
      </div>
      <div className={large ? 'large-options loudness-options' : 'theme-options loudness-options'} role="group" aria-labelledby="loudness-label">
        {modes.map(option => (
          <button key={option.mode} type="button" className={mode === option.mode ? 'selected' : undefined} aria-pressed={mode === option.mode} aria-disabled={busy || undefined} data-focus={large ? `loudness-${option.mode}` : undefined} onClick={() => void select(option.mode)}>
            {option.label}
          </button>
        ))}
      </div>
    </section>
  )
}
