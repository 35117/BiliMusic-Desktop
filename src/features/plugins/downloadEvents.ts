import {accountEpoch} from '../../services/accountScope'
import {DOWNLOAD_ACTIVITY_EVENT, hasActiveDownloads, listDownloads, type DownloadRecord} from '../../services/desktopApi'

export function downloadUpdates(before: Map<string, DownloadRecord>, after: Map<string, DownloadRecord>) {
  const updated = []
  for (const row of after.values()) {
    const old = before.get(row.id)
    if (!old || old.status !== row.status || old.receivedBytes !== row.receivedBytes || old.totalBytes !== row.totalBytes) {
      updated.push({row, removed: false})
    }
  }
  for (const row of before.values()) if (!after.has(row.id)) updated.push({row, removed: true})
  return updated
}

export function installDownloadEvents(subscribed: () => boolean, publish: (row: DownloadRecord, removed: boolean) => void) {
  let previous: Map<string, DownloadRecord> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let account = accountEpoch()
  let running = false
  let queued = false
  let stopped = false
  const refresh = () => {
    clearTimeout(timer)
    if (stopped || !subscribed()) {
      previous = undefined
      return
    }
    if (running) {
      queued = true
      return
    }
    const captured = accountEpoch()
    if (captured !== account) previous = undefined
    account = captured
    running = true
    void listDownloads()
      .then(rows => {
        if (stopped || accountEpoch() !== captured || !subscribed()) return
        const next = new Map(rows.map(row => [row.id, row]))
        if (previous) for (const {row, removed} of downloadUpdates(previous, next)) publish(row, removed)
        previous = next
      })
      .catch(() => undefined)
      .finally(() => {
        running = false
        if (stopped) return
        if (queued) {
          queued = false
          refresh()
        } else if (hasActiveDownloads() && subscribed()) timer = setTimeout(refresh, 1000)
      })
  }
  window.addEventListener(DOWNLOAD_ACTIVITY_EVENT, refresh)
  window.addEventListener('bilimusic-offline-files-changed', refresh)
  return {
    refresh,
    stop() {
      stopped = true
      clearTimeout(timer)
      window.removeEventListener(DOWNLOAD_ACTIVITY_EVENT, refresh)
      window.removeEventListener('bilimusic-offline-files-changed', refresh)
    }
  }
}
