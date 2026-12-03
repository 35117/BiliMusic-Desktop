import {sendSystemNotification} from '../../services/systemNotifications'
import {failure, record, string} from './context'
import type {Handler} from './music'

export const notificationHandlers: Record<string, Handler> = {
  async 'notifications.send'(session, call) {
    session.check()
    const input = record(call.args[0])
    const result = await sendSystemNotification({
      title: string(input.title, 160),
      body: input.body === undefined ? undefined : string(input.body, 500)
    })
    session.check()
    if (result === 'unsupported') failure('unsupported', '当前平台不支持系统通知')
    if (result === 'permission_denied') failure('permission_denied', '系统通知权限未开启，请先通过 host.requestPermission 申请')
    if (result === 'failed') failure('internal', '系统通知发送失败')
  }
}
