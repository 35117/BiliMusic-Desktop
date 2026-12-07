import {useEffect, useState} from 'react'
import {Sparkles} from '../../shared/icons'
import {getAutoMatchLinkedFolders, setAutoMatchLinkedFolders} from '../../services/settings'
import {commandErrorMessage} from '../../services/userErrors'

export function AutoMatchLinkedSetting() {
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const value = await getAutoMatchLinkedFolders()
        if (alive) setEnabled(value)
      } catch (cause) {
        if (alive) setError(commandErrorMessage(cause))
      }
    })()
    return () => {
      alive = false
    }
  }, [])
  const toggle = async () => {
    const next = !enabled
    setEnabled(next)
    setBusy(true)
    setError('')
    try {
      await setAutoMatchLinkedFolders(next)
    } catch (cause) {
      setEnabled(!next)
      setError(commandErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="settings-card">
      <div className="settings-icon">
        <Sparkles />
      </div>
      <div>
        <strong id="auto-match-linked-label">关联收藏夹后自动匹配</strong>
        <small>关联完成后自动开始匹配收藏夹里的歌曲，撞到限流会暂停</small>
        {error && <small role="alert">{error}</small>}
      </div>
      <button className="auto-resume-switch" type="button" role="switch" aria-labelledby="auto-match-linked-label" aria-checked={enabled} disabled={busy} onClick={() => void toggle()}>
        <span aria-hidden="true" />
      </button>
    </section>
  )
}
