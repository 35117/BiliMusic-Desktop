import type {QueryClient} from '@tanstack/react-query'
import {create} from 'zustand'
import type {Track} from '../../domain/track'
import {accountEpoch} from '../../services/accountScope'
import {biliPauseMessage} from '../../services/biliRequestStatus'
import {runLinkedMatch, useLinkedMatchJobs} from '../../services/linkedBatchMatching'
import {getAutoMatchLinkedFolders} from '../../services/settings'
import {commandErrorMessage} from '../../services/userErrors'
import {linkedMatchCallbacks} from './linkedMatchCallbacks'

export type LinkedAutoMatchNotice = {text: string; failed?: boolean}
export type LinkedAutoMatchTarget = {id: number; name: string; tracks: Track[]}

/** Progress of the background queue that starts after folders are linked. */
export const useLinkedAutoMatch = create<{notice?: LinkedAutoMatchNotice}>(() => ({}))

const scheduled = new Set<number>()
let queue: Promise<void> = Promise.resolve()

export function clearLinkedAutoMatchNotice() {
  useLinkedAutoMatch.setState({notice: undefined})
}

const notice = (text: string, failed = false) => useLinkedAutoMatch.setState({notice: {text, failed}})

function pauseText(reason: string | undefined, retryAt: number | undefined) {
  if (reason === 'network') return '网络连接中断'
  if (reason === 'rateLimited' || reason === 'verificationRequired' || reason === 'authRequired') {
    return biliPauseMessage(retryAt === undefined ? {reason} : {reason, retryAt})
  }
  if (reason === 'user') return '匹配已暂停'
  return '匹配过程中出现错误'
}

type Outcome = {text: string; stop?: boolean}

async function enabledBySetting() {
  try {
    return await getAutoMatchLinkedFolders()
  } catch {
    return false
  }
}

/** Start one folder; a failed request ends the queue. */
async function startFolder(client: QueryClient, target: LinkedAutoMatchTarget, switched: () => boolean) {
  try {
    await runLinkedMatch(target.id, linkedMatchCallbacks(client), {tracks: target.tracks})
    return true
  } catch (cause) {
    if (!switched()) notice(`「${target.name}」自动匹配失败：${commandErrorMessage(cause)}`, true)
    return false
  }
}

/** What the finished attempt means for the rest of the queue. */
function outcome(target: LinkedAutoMatchTarget): Outcome | undefined {
  const status = useLinkedMatchJobs.getState()[target.id]
  const job = status?.job
  const name = target.name
  if (status?.error) return {text: `「${name}」自动匹配失败：${status.error}`, stop: true}
  if (job?.state === 'completed' || job?.state === 'cancelled') return undefined
  if (job?.state === 'paused') return {text: `「${name}」自动匹配已暂停：${pauseText(job.reason, job.retryAt)}`, stop: true}
  if (job?.state === 'running') return {text: `「${name}」正在匹配，已停止自动匹配`, stop: true}
  return {text: `「${name}」自动匹配失败：匹配没有完成`, stop: true}
}

async function drain(client: QueryClient, targets: LinkedAutoMatchTarget[]) {
  const epoch = accountEpoch()
  const switched = () => epoch !== accountEpoch()
  try {
    if (!(await enabledBySetting())) return
    for (const target of targets) {
      if (switched()) {
        notice('已切换账号，自动匹配已停止', true)
        return
      }
      if (!target.tracks.length) continue
      notice(`正在自动匹配「${target.name}」…`)
      if (!(await startFolder(client, target, switched))) return
      if (switched()) {
        notice('已切换账号，自动匹配已停止', true)
        return
      }
      const result = outcome(target)
      if (!result) continue
      notice(result.text, true)
      if (result.stop) return
    }
    notice('收藏夹自动匹配完成')
  } finally {
    for (const target of targets) scheduled.delete(target.id)
  }
}

/** Queue new links one folder at a time; a paused or failed run stops the rest. */
export function scheduleAutoLinkedMatch(client: QueryClient, targets: LinkedAutoMatchTarget[]) {
  const fresh = targets.filter(target => !scheduled.has(target.id))
  if (!fresh.length) return
  for (const target of fresh) scheduled.add(target.id)
  queue = queue.then(() => drain(client, fresh)).catch(() => {})
}
