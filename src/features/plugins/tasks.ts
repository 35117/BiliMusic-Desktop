import {failure, type Data, type Grant, type PluginManifest} from './context'

export type ScheduledTask = {id: string; command: string; atMs: number; args?: unknown; repeatMs?: number}
type TaskEvent = ScheduledTask & {status: 'scheduled' | 'running' | 'cancelled' | 'completed' | 'failed'}
type Account = {partition: string; session: string}
type Extension = {manifest: PluginManifest; grants: Grant[]}
type Timer = ReturnType<typeof setTimeout>
type Dependencies = {
  account: () => Promise<Account>
  epoch: () => number
  read: (key: string) => string | null
  write: (key: string, value: string) => void
  now?: () => number
  schedule?: (callback: () => void, delay: number) => Timer
  cancel?: (timer: Timer) => void
}
type Ports = {run: (plugin: string, kind: string, payload: Data) => Promise<unknown>; changed: (plugin: string, event: TaskEvent, session: string) => void}
type Running = {plugin: string; version: string; task: ScheduledTask; account: string; superseded: boolean}

const MAX_TASKS = 32
const MAX_TIMEOUT = 2 ** 31 - 1
const START_INTERVAL = 1_000

function taskKey(plugin: string) {
  return `bilimusic.plugin.tasks:${plugin}`
}

function allowedCommands({manifest, grants}: Extension) {
  const scope = grants.find(grant => grant.name === 'tasks.background')?.scope
  const commands = scope && typeof scope === 'object' && 'commands' in scope ? scope.commands : undefined
  return new Set(manifest.contributes?.commands?.filter(command => Array.isArray(commands) && commands.includes(command.id)).map(command => command.id))
}

export function createTaskScheduler({account, epoch, read, write, now = Date.now, schedule = setTimeout, cancel = clearTimeout}: Dependencies) {
  let accountState: (Account & {epoch: number}) | undefined
  let available = new Map<string, {version: string; commands: Set<string>}>()
  let ports: Ports | undefined
  let timer: Timer | undefined
  let pending: Promise<void> = Promise.resolve()
  let generation = 0
  let running: Running | undefined
  let nextStart = 0

  function partition() {
    if (accountState?.epoch !== epoch()) return undefined
    return accountState
  }

  function load(plugin: string): Record<string, unknown> {
    try {
      const stored: unknown = JSON.parse(read(taskKey(plugin)) ?? '{}')
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored as Record<string, unknown>
    } catch {
      /* A damaged local record has no runnable tasks. */
    }
    return {}
  }

  function rows(plugin: string, scope: string): ScheduledTask[] {
    const stored = load(plugin)[scope]
    if (!Array.isArray(stored)) return []
    const tasks: unknown[] = stored
    return tasks.filter((task): task is ScheduledTask => {
      if (!task || typeof task !== 'object') return false
      const {id, command, atMs, repeatMs} = task as Partial<ScheduledTask>
      return typeof id === 'string' && typeof command === 'string' && typeof atMs === 'number' && Number.isSafeInteger(atMs) && atMs >= 0 && (repeatMs === undefined || (Number.isSafeInteger(repeatMs) && repeatMs >= START_INTERVAL))
    })
  }

  function store(plugin: string, scope: string, next: ScheduledTask[]) {
    const records = load(plugin)
    if (next.length) records[scope] = next
    else delete records[scope]
    write(taskKey(plugin), JSON.stringify(records))
  }

  function changed(plugin: string, task: ScheduledTask, status: TaskEvent['status']) {
    const scope = partition()
    if (scope) ports?.changed(plugin, {...task, status}, scope.session)
  }

  function clearTimer() {
    if (timer !== undefined) cancel(timer)
    timer = undefined
  }

  function eligible(plugin: string, command: string) {
    return available.get(plugin)?.commands.has(command) === true
  }

  function arm() {
    clearTimer()
    const scope = partition()
    if (!scope || !ports || running) return
    let next: {plugin: string; task: ScheduledTask} | undefined
    for (const [plugin, {commands}] of available) {
      for (const task of rows(plugin, scope.partition)) {
        if (commands.has(task.command) && (!next || task.atMs < next.task.atMs)) next = {plugin, task}
      }
    }
    if (!next) return
    const {plugin, task} = next
    const delay = Math.max(task.atMs, nextStart) - now()
    timer = schedule(
      () => {
        timer = undefined
        if (partition() !== scope || !eligible(plugin, task.command)) return
        void run(plugin, task, scope)
      },
      Math.min(MAX_TIMEOUT, Math.max(0, delay))
    )
  }

  async function run(plugin: string, task: ScheduledTask, scope: Account) {
    const version = available.get(plugin)?.version
    if (!ports || !version) return
    const startedAt = now()
    if (startedAt < Math.max(task.atMs, nextStart)) {
      arm()
      return
    }
    const tasks = rows(plugin, scope.partition)
    if (!tasks.some(item => item.id === task.id && item.command === task.command && item.atMs === task.atMs)) {
      arm()
      return
    }
    const active: Running = {plugin, version, task, account: scope.session, superseded: false}
    running = active
    nextStart = startedAt + START_INTERVAL
    const upcoming = tasks.filter(item => item.id !== task.id)
    if (task.repeatMs !== undefined) {
      const elapsed = Math.floor((startedAt - task.atMs) / task.repeatMs)
      const atMs = task.atMs + (elapsed + 1) * task.repeatMs
      if (Number.isSafeInteger(atMs)) upcoming.push({...task, atMs})
    }
    let saved = false
    try {
      store(plugin, scope.partition, upcoming)
      saved = true
      changed(plugin, task, 'running')
      await ports.run(plugin, 'command', {
        id: task.command,
        args: task.args ?? null,
        context: {trigger: 'schedule', userInitiated: false},
        taskAccount: scope.session
      })
      if (!active.superseded && partition()?.session === active.account) changed(plugin, task, 'completed')
    } catch {
      if (!active.superseded && partition()?.session === active.account) changed(plugin, task, 'failed')
    } finally {
      if (running === active) {
        running = undefined
        if (saved) arm()
      }
    }
  }

  function supersede(plugin: string, id: string) {
    if (running?.plugin === plugin && running.task.id === id) running.superseded = true
  }

  function current(plugin: string) {
    const scope = partition()
    if (!scope) failure('stale_context', '插件任务账号尚未准备好')
    if (!available.has(plugin)) failure('permission_denied', '插件任务授权已失效')
    return {scope, tasks: rows(plugin, scope.partition)}
  }

  return {
    reconcile(extensions: Extension[], callbacks: Ports) {
      ports = callbacks
      available = new Map(
        extensions
          .map(
            extension =>
              [
                extension.manifest.id,
                {
                  version: extension.manifest.version,
                  commands: allowedCommands(extension)
                }
              ] as const
          )
          .filter(([, source]) => source.commands.size > 0)
      )
      if (running && (available.get(running.plugin)?.version !== running.version || !eligible(running.plugin, running.task.command))) {
        running.superseded = true
      }
      if (partition()) {
        arm()
        return
      }
      const ticket = ++generation
      const expectedEpoch = epoch()
      pending = account()
        .then(scope => {
          if (ticket !== generation || expectedEpoch !== epoch()) return
          accountState = {...scope, epoch: expectedEpoch}
          arm()
        })
        .catch(() => undefined)
    },
    suspend() {
      generation++
      accountState = undefined
      available.clear()
      clearTimer()
      pending = Promise.resolve()
      if (running) running.superseded = true
      running = undefined
    },
    ready() {
      return pending
    },
    schedule(plugin: string, task: ScheduledTask) {
      const {scope, tasks} = current(plugin)
      if (!eligible(plugin, task.command)) failure('permission_denied', '未授权执行这个后台命令')
      const next = tasks.filter(item => item.id !== task.id)
      if (next.length >= MAX_TASKS) failure('limit_exceeded', '此插件的任务已达上限')
      store(plugin, scope.partition, [...next, task])
      supersede(plugin, task.id)
      changed(plugin, task, 'scheduled')
      arm()
      return task.id
    },
    list(plugin: string) {
      const {tasks} = current(plugin)
      if (running?.plugin === plugin && !running.superseded && !tasks.some(task => task.id === running?.task.id)) {
        tasks.push(running.task)
      }
      return tasks.filter(task => eligible(plugin, task.command))
    },
    cancel(plugin: string, id: string) {
      const {scope, tasks} = current(plugin)
      const queued = tasks.find(task => task.id === id)
      const task = queued ?? (running?.plugin === plugin && !running.superseded && running.task.id === id ? running.task : undefined)
      if (!task || !eligible(plugin, task.command)) return
      if (queued)
        store(
          plugin,
          scope.partition,
          tasks.filter(item => item.id !== id)
        )
      supersede(plugin, id)
      changed(plugin, task, 'cancelled')
      arm()
    }
  }
}
