import {requestSystemNotificationPermission, sendSystemNotification, systemNotificationsSupported} from './systemNotifications'

// Desktop and mobile send feedback notifications through the OS; HarmonyOS has
// no plugin build, so the preference stays hidden there.
// Revisions are recorded even while notifications are off: turning the option
// on should announce later progress, not replay everything already seen.
const preferenceKey = 'bilimusic:feedback-notifications'
const notifiedKey = 'bilimusic:feedback-notified-revisions'
const revisionFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
const notificationTitle = 'BiliMusic 反馈有新进展'
export type NotificationPreferenceResult = {enabled: boolean; reason?: 'denied' | 'unsupported'}

export function feedbackNotificationsSupported() {
  return systemNotificationsSupported()
}

export function feedbackNotificationsEnabled() {
  try {
    return localStorage.getItem(preferenceKey) === '1'
  } catch {
    return false
  }
}

function savePreference(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(preferenceKey, '1')
    else localStorage.removeItem(preferenceKey)
  } catch {
    // Keep the in-memory callers working when storage is unavailable.
  }
}

export async function setFeedbackNotificationsEnabled(enabled: boolean): Promise<NotificationPreferenceResult> {
  if (!enabled) {
    savePreference(false)
    return {enabled: false}
  }
  const permission = await requestSystemNotificationPermission()
  if (permission === 'unsupported') return {enabled: false, reason: 'unsupported'}
  if (permission === 'denied') return {enabled: false, reason: 'denied'}
  savePreference(true)
  return {enabled: true}
}

function notifiedRevisions() {
  const notified = new Map<string, string>()
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(notifiedKey) ?? '[]')
    if (Array.isArray(saved)) {
      for (const pair of saved) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && revisionFormat.test(pair[1])) notified.set(pair[0], pair[1])
      }
    }
  } catch {
    // Start from an empty baseline when stored markers are unreadable.
  }
  return notified
}

function saveNotifiedRevisions(notified: ReadonlyMap<string, string>) {
  try {
    localStorage.setItem(notifiedKey, JSON.stringify([...notified]))
  } catch {
    // Revisions are still deduplicated for this app session.
  }
}

/**
 * Records every revision already seen on this device and returns how many were
 * newer than the last recorded one. Callers that represent a background check
 * notify for that count; opening a history detail only records it.
 */
export function recordFeedbackUpdateRevisions(updates: ReadonlyMap<string, string>) {
  const notified = notifiedRevisions()
  let fresh = 0
  for (const [localId, revision] of updates) {
    if (!revisionFormat.test(revision) || revision <= (notified.get(localId) ?? '')) continue
    notified.set(localId, revision)
    fresh++
  }
  if (fresh) saveNotifiedRevisions(notified)
  return fresh
}

export async function notifyFeedbackUpdateProgress(count: number) {
  if (count < 1 || !feedbackNotificationsEnabled()) return
  await sendSystemNotification({
    title: notificationTitle,
    body: count === 1 ? '你提交的反馈有了新的处理进展，打开「我的反馈」查看。' : `你提交的 ${count} 条反馈有了新的处理进展，打开「我的反馈」查看。`
  })
}
