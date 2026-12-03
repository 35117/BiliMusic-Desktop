import {isTauri} from '@tauri-apps/api/core'
import {create} from 'zustand'
import {accountEpoch} from './accountScope'
import {readFeedbackAccount, readTrackedFeedbackUpdates} from './feedback'
import {feedbackNotificationsEnabled, notifyFeedbackUpdateProgress, recordFeedbackUpdateRevisions} from './feedbackNotifications'

const storageKey = 'bilimusic:feedback-read-revisions'
const revisionFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
const pollInterval = 15 * 60_000
const foregroundInterval = 5 * 60_000
type Inbox = {
  accountSession?: string
  updates: ReadonlyMap<string, string>
  unreadIds: ReadonlySet<string>
}

const emptyInbox: Inbox = {accountSession: undefined, updates: new Map(), unreadIds: new Set()}
export const useFeedbackUpdates = create<Inbox>(() => emptyInbox)
let readRevisions: Map<string, string> | undefined

function seenRevisions() {
  if (readRevisions) return readRevisions
  readRevisions = new Map()
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(saved)) {
      for (const pair of saved) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && revisionFormat.test(pair[1])) readRevisions.set(pair[0], pair[1])
      }
    }
  } catch {
    // Keep read markers in memory when local storage is unavailable.
  }
  return readRevisions
}

function publishUpdates(updates: ReadonlyMap<string, string>) {
  const seen = seenRevisions()
  const unreadIds = new Set<string>()
  for (const [id, revision] of updates) {
    if (revision > (seen.get(id) ?? '')) unreadIds.add(id)
  }
  const previous = useFeedbackUpdates.getState().unreadIds
  useFeedbackUpdates.setState({updates, unreadIds: unreadIds.size === previous.size && [...unreadIds].every(id => previous.has(id)) ? previous : unreadIds})
  return recordFeedbackUpdateRevisions(updates)
}

export function reportFeedbackStatus(accountSession: string, localId: string, revision: string, seen = false) {
  const inbox = useFeedbackUpdates.getState()
  if (inbox.accountSession !== accountSession || !revisionFormat.test(revision)) return
  const read = seenRevisions()
  const readChanged = seen && revision > (read.get(localId) ?? '')
  if (readChanged) {
    read.set(localId, revision)
    try {
      localStorage.setItem(storageKey, JSON.stringify([...read]))
    } catch {
      // Still keep the most recent version read for this app session.
    }
  }
  if (revision > (inbox.updates.get(localId) ?? '')) publishUpdates(new Map(inbox.updates).set(localId, revision))
  else if (readChanged) publishUpdates(inbox.updates)
}

export function startFeedbackUpdateChecks() {
  if (!isTauri()) return () => {}
  let active = true
  let switching = false
  let running: symbol | undefined
  let lastAttempt = -Infinity

  // Keep polling while hidden only when notifications can surface the result;
  // otherwise background checks would cost network traffic for a badge no one sees.
  const shouldCheck = () =>
    active && !switching && !running && (!document.hidden || feedbackNotificationsEnabled()) && navigator.onLine !== false && Date.now() - lastAttempt >= foregroundInterval

  const check = async () => {
    if (!shouldCheck()) return
    const request = Symbol()
    const epoch = accountEpoch()
    const current = () => active && running === request && epoch === accountEpoch()
    running = request
    lastAttempt = Date.now()
    try {
      const account = await readFeedbackAccount()
      if (!current()) return
      if (!account) {
        useFeedbackUpdates.setState(emptyInbox)
        return
      }
      if (useFeedbackUpdates.getState().accountSession !== account.accountSession) useFeedbackUpdates.setState({...emptyInbox, accountSession: account.accountSession})
      const before = useFeedbackUpdates.getState().updates
      const result = await readTrackedFeedbackUpdates(account.accountSession)
      if (!current()) return
      const updates = new Map<string, string>()
      for (const item of result) {
        if (revisionFormat.test(item.updateRevision)) updates.set(item.localId, item.updateRevision)
      }
      // Preserve newer details while allowing an omitted receipt to expire.
      for (const [id, revision] of useFeedbackUpdates.getState().updates) {
        if ((updates.has(id) || revision !== before.get(id)) && revision > (updates.get(id) ?? '')) updates.set(id, revision)
      }
      const fresh = publishUpdates(updates)
      if (fresh) void notifyFeedbackUpdateProgress(fresh)
    } catch {
      // Retry on the next foreground check or interval. Keep existing unread updates.
    } finally {
      if (running === request) running = undefined
    }
  }
  const wake = () => void check()
  const changed = () => {
    switching = false
    lastAttempt = -Infinity
    wake()
  }
  const changing = () => {
    switching = true
    running = undefined
    useFeedbackUpdates.setState(emptyInbox)
  }
  const interval = window.setInterval(wake, pollInterval)
  window.addEventListener('bilimusic-account-changing', changing)
  window.addEventListener('bilimusic-account-changed', changed)
  window.addEventListener('focus', wake)
  window.addEventListener('online', wake)
  document.addEventListener('visibilitychange', wake)
  wake()
  return () => {
    active = false
    window.clearInterval(interval)
    window.removeEventListener('bilimusic-account-changing', changing)
    window.removeEventListener('bilimusic-account-changed', changed)
    window.removeEventListener('focus', wake)
    window.removeEventListener('online', wake)
    document.removeEventListener('visibilitychange', wake)
    useFeedbackUpdates.setState(emptyInbox)
  }
}
