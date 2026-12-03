import {isTauri} from '@tauri-apps/api/core'
import {isOHOS} from './platform'

// Single entry point for OS notifications. The Tauri plugin is loaded lazily so
// platforms without its crate (HarmonyOS) can still bundle the same frontend.
type NotificationApi = typeof import('@tauri-apps/plugin-notification')
export type SystemNotificationPermission = 'granted' | 'prompt' | 'unsupported'
export type SystemNotificationResult = 'sent' | 'permission_denied' | 'unsupported' | 'failed'
export type SystemNotificationInput = {title: string; body?: string}

let notificationModule: Promise<NotificationApi | undefined> | undefined

export function systemNotificationsSupported() {
  return isTauri() && !isOHOS
}

function notificationApi() {
  if (!systemNotificationsSupported()) return Promise.resolve(undefined)
  notificationModule ??= import('@tauri-apps/plugin-notification').catch((): undefined => undefined)
  return notificationModule
}

export async function systemNotificationPermission(): Promise<SystemNotificationPermission> {
  const api = await notificationApi()
  if (!api) return 'unsupported'
  try {
    return (await api.isPermissionGranted()) ? 'granted' : 'prompt'
  } catch {
    return 'unsupported'
  }
}

export async function requestSystemNotificationPermission(): Promise<'granted' | 'denied' | 'unsupported'> {
  const api = await notificationApi()
  if (!api) return 'unsupported'
  try {
    if (await api.isPermissionGranted()) return 'granted'
    return (await api.requestPermission()) === 'granted' ? 'granted' : 'denied'
  } catch {
    return 'unsupported'
  }
}

export async function sendSystemNotification(input: SystemNotificationInput): Promise<SystemNotificationResult> {
  const api = await notificationApi()
  if (!api) return 'unsupported'
  try {
    if (!(await api.isPermissionGranted())) return 'permission_denied'
    api.sendNotification(input)
    return 'sent'
  } catch {
    return 'failed'
  }
}
