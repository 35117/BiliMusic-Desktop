import {invoke, isTauri} from '@tauri-apps/api/core'
import {loadMusicLexiconPayload} from '../domain/musicLexicon'

type CachedLexicon = {payloadJson: string}
type LexiconCheck = {status: 'updated' | 'up_to_date' | 'skipped' | 'failed'; payloadJson?: string}

export function startMusicLexiconChecks() {
  if (!isTauri()) return () => {}

  let active = true
  let checking = false
  const load = invoke<CachedLexicon | null>('music_lexicon_load')
    .then(cached => (active && cached ? loadMusicLexiconPayload(cached.payloadJson) : undefined))
    .catch(() => undefined)

  const check = async () => {
    if (!active || checking || navigator.onLine === false) return
    checking = true
    try {
      await load
      if (!active) return
      const result = await invoke<LexiconCheck>('music_lexicon_check_update', {force: false})
      if (active && result.status === 'updated' && result.payloadJson) loadMusicLexiconPayload(result.payloadJson)
    } catch {
      // The local cache or bundled seed stays active when refresh fails.
    } finally {
      checking = false
    }
  }

  const wake = () => void check()
  const interval = window.setInterval(wake, 60 * 60_000)
  window.addEventListener('online', wake)
  wake()
  return () => {
    active = false
    window.clearInterval(interval)
    window.removeEventListener('online', wake)
  }
}
