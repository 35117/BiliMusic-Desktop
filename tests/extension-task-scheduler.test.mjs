import assert from 'node:assert/strict'
import test from 'node:test'
import {build} from 'esbuild'

const {outputFiles} = await build({
  entryPoints: ['src/features/plugins/tasks.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [
    {
      name: 'task-scheduler-fixture',
      setup(plugin) {
        plugin.onResolve({filter: /^\.\/context$/}, args => ({path: args.path, namespace: 'fixture'}))
        plugin.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({
          contents: 'export const failure = (code, message) => { throw Object.assign(new Error(message), {code}) }'
        }))
      }
    }
  ]
})
const {createTaskScheduler} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const plugin = 'author.scheduler'
const key = 'bilimusic.plugin.tasks:author.scheduler'
const declared = [{id: 'sync'}, {id: 'other'}]
const allowed = (commands = ['sync'], version = '1.0.0') => [
  {
    manifest: {id: plugin, version, contributes: {commands: declared}},
    grants: [{name: 'tasks.background', scope: {commands}}]
  }
]
const task = (id, atMs, repeatMs) => ({id, command: 'sync', atMs, repeatMs})
const idle = () => new Promise(resolve => setImmediate(resolve))

function fixture() {
  const storage = new Map()
  const timers = new Map()
  const events = []
  const executions = []
  let now = 1_000
  let epoch = 0
  let next = 0
  let scope = {partition: 'local.db', session: 'session-a'}
  let execute = async () => null
  let resolveAccount = () => Promise.resolve(scope)
  const dependencies = {
    now: () => now,
    epoch: () => epoch,
    account: () => resolveAccount(),
    read: key => storage.get(key) ?? null,
    write: (key, value) => storage.set(key, value),
    schedule(fn, delay) {
      const timer = ++next
      timers.set(timer, {fn, time: now + delay})
      return timer
    },
    cancel: timer => timers.delete(timer)
  }
  const ports = {
    run(id, kind, payload) {
      assert.equal(id, plugin)
      assert.equal(kind, 'command')
      executions.push({time: now, ...payload})
      return execute()
    },
    changed(id, event) {
      assert.equal(id, plugin)
      events.push(event)
    }
  }
  let scheduler = createTaskScheduler(dependencies)
  return {
    get scheduler() {
      return scheduler
    },
    storage,
    timers,
    events,
    executions,
    reconcile(extensions = allowed()) {
      scheduler.reconcile(extensions, ports)
      return scheduler.ready()
    },
    restart() {
      scheduler.suspend()
      scheduler = createTaskScheduler(dependencies)
    },
    switchAccount(partition, session) {
      epoch++
      scope = {partition, session}
    },
    setExecutor(handler) {
      execute = handler
    },
    setAccountResolver(handler) {
      resolveAccount = handler
    },
    async tick(at) {
      now = at
      for (const [id, timer] of [...timers]) {
        if (timer.time > now) continue
        timers.delete(id)
        timer.fn()
      }
      await idle()
    }
  }
}

test('persists one task per ID, rejects unauthorized commands and reports lifecycle details', async () => {
  const f = fixture()
  await f.reconcile()
  assert.equal(f.scheduler.schedule(plugin, {...task('a', 2_000), args: {value: 1}}), 'a')
  assert.equal(f.scheduler.schedule(plugin, {...task('a', 3_000), args: {value: 2}}), 'a')
  assert.throws(() => f.scheduler.schedule(plugin, {...task('b', 2_000), command: 'other'}), {code: 'permission_denied'})
  await f.tick(2_000)
  assert.deepEqual(f.executions, [])
  await f.tick(3_000)
  assert.deepEqual(f.executions, [
    {
      time: 3_000,
      id: 'sync',
      args: {value: 2},
      context: {trigger: 'schedule', userInitiated: false},
      taskAccount: 'session-a'
    }
  ])
  assert.deepEqual(
    f.events.map(({id, command, status}) => [id, command, status]),
    [
      ['a', 'sync', 'scheduled'],
      ['a', 'sync', 'scheduled'],
      ['a', 'sync', 'running'],
      ['a', 'sync', 'completed']
    ]
  )
  assert.deepEqual(f.scheduler.list(plugin), [])
})

test('suspends inactive and revoked tasks and restores eligible tasks without a catch-up burst', async () => {
  const f = fixture()
  await f.reconcile()
  f.scheduler.schedule(plugin, task('repeat', 2_000, 2_000))
  f.scheduler.schedule(plugin, task('one-shot', 3_000))
  await f.reconcile([])
  assert.equal(f.timers.size, 0)
  await f.tick(50_000)
  assert.deepEqual(f.executions, [])
  await f.reconcile(allowed(['other'], '2.0.0'))
  assert.deepEqual(f.scheduler.list(plugin), [])
  assert.equal(f.timers.size, 0)
  f.restart()
  await f.reconcile(allowed(['sync'], '2.0.0'))
  await f.tick(50_000)
  assert.equal(f.executions.length, 1)
  assert.deepEqual(
    f.scheduler.list(plugin).map(({id, atMs}) => [id, atMs]),
    [
      ['one-shot', 3_000],
      ['repeat', 52_000]
    ]
  )
  await f.tick(50_999)
  assert.equal(f.executions.length, 1)
  await f.tick(51_000)
  assert.equal(f.executions.length, 2)
  await f.tick(52_000)
  assert.equal(f.executions.length, 3)
})

test('isolates persisted tasks by account and discards a delayed lookup from a suspended session', async () => {
  const f = fixture()
  let finishAccount
  f.setAccountResolver(
    () =>
      new Promise(resolve => {
        finishAccount = resolve
      })
  )
  const oldLookup = f.reconcile()
  f.switchAccount('other.db', 'session-b')
  f.scheduler.suspend()
  f.setAccountResolver(async () => ({partition: 'other.db', session: 'session-b'}))
  await f.reconcile()
  f.scheduler.schedule(plugin, task('b', 4_000))
  finishAccount({partition: 'local.db', session: 'session-a'})
  await oldLookup
  f.switchAccount('local.db', 'session-c')
  f.scheduler.suspend()
  f.setAccountResolver(async () => ({partition: 'local.db', session: 'session-c'}))
  await f.reconcile()
  assert.deepEqual(f.scheduler.list(plugin), [])
  await f.tick(4_000)
  assert.deepEqual(f.executions, [])
  f.switchAccount('other.db', 'session-d')
  f.scheduler.suspend()
  f.setAccountResolver(async () => ({partition: 'other.db', session: 'session-d'}))
  await f.reconcile()
  await f.tick(4_000)
  assert.equal(f.executions[0].taskAccount, 'session-d')
})

test('cancel and replacements suppress stale completion, preserve unrelated tasks and respect the queue limit', async () => {
  const f = fixture()
  await f.reconcile()
  let finish
  f.setExecutor(
    () =>
      new Promise(resolve => {
        finish = resolve
      })
  )
  f.scheduler.schedule(plugin, task('running', 2_000))
  await f.tick(2_000)
  assert.equal(f.scheduler.list(plugin)[0].id, 'running')
  f.scheduler.cancel(plugin, 'running')
  f.scheduler.cancel(plugin, 'running')
  f.scheduler.schedule(plugin, task('running', 4_000))
  finish()
  await idle()
  assert.deepEqual(
    f.events.filter(event => event.id === 'running').map(event => event.status),
    ['scheduled', 'running', 'cancelled', 'scheduled']
  )
  for (let index = 1; index < 32; index++) f.scheduler.schedule(plugin, task(`queued-${index}`, 5_000))
  assert.throws(() => f.scheduler.schedule(plugin, task('extra', 6_000)), {code: 'limit_exceeded'})
  f.scheduler.cancel(plugin, 'queued-1')
  assert.equal(f.scheduler.schedule(plugin, task('extra', 6_000)), 'extra')
  assert.equal(f.scheduler.list(plugin).length, 32)
})

test('old unscoped tasks are not reassigned and uninstall cleanup cannot resurrect a queued repeat', async () => {
  const f = fixture()
  f.storage.set(key, JSON.stringify([task('unscoped', 2_000)]))
  await f.reconcile()
  assert.deepEqual(f.scheduler.list(plugin), [])
  f.scheduler.schedule(plugin, task('queued', 2_000, 1_000))
  f.storage.delete(key)
  await f.tick(2_000)
  assert.deepEqual(f.executions, [])
  assert.equal(f.storage.has(key), false)
})

test('an upgraded version resumes queued repeats without receiving the old command completion', async () => {
  const f = fixture()
  await f.reconcile()
  let finish
  f.setExecutor(
    () =>
      new Promise(resolve => {
        finish = resolve
      })
  )
  f.scheduler.schedule(plugin, task('repeating', 2_000, 2_000))
  await f.tick(2_000)
  await f.reconcile(allowed(['sync'], '2.0.0'))
  finish()
  await idle()
  assert.deepEqual(
    f.events.map(event => event.status),
    ['scheduled', 'running']
  )
  assert.equal(f.scheduler.list(plugin)[0].atMs, 4_000)
  f.setExecutor(async () => null)
  await f.tick(4_000)
  assert.deepEqual(
    f.events.map(event => event.status),
    ['scheduled', 'running', 'running', 'completed']
  )
})
