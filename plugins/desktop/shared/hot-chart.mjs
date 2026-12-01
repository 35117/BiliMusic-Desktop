const FRESH_MS = 30 * 60 * 1000
const RETRY_MS = 60 * 1000
const CHART = 'chart'

const sourceFields = {
  bilibili: {rows: body => body?.trending?.list, keyword: 'keyword', max: 10},
  qq: {rows: body => body?.code === 0 && body.hotkey?.code === 0 && body.hotkey.data?.ret_code === 0 && body.hotkey.data.vec_hotkey, keyword: 'query', max: 30},
  netease: {rows: body => body?.code === 200 && body.data, keyword: 'searchWord', max: 30}
}

const HOT = {kind: 'hot', label: '热'}
const NEW = {kind: 'new', label: '新'}
const sourceBadge = {
  bilibili: row => {
    const icon = typeof row.icon === 'string' && row.icon.split('/').at(-1)
    if (icon === 'lrx9rnKo24.png') return HOT
    if (icon === 'UF7B1wVKT2.png') return NEW
  },
  qq: row => {
    if (row.desc_icon_text === '热') return HOT
    if (row.desc_icon_text === '新' || row.description === '新歌') return NEW
  },
  netease: row => {
    if (row.iconType === 4) return {kind: 'hot', label: '爆'}
    if (row.iconType === 5) return {kind: 'rising', label: '上升'}
  }
}

function word(value) {
  if (typeof value !== 'string') return
  const clean = value.trim().replace(/\s+/gu, ' ')
  if (clean && Array.from(clean).length <= 120) return clean
}

export function parseChart(source, body) {
  const fields = sourceFields[source]
  const rows = fields.rows(body)
  if (!Array.isArray(rows)) throw new Error('热搜数据暂时不可用')
  const terms = new Set()
  const result = []
  for (const row of rows) {
    const keyword = word(row?.[fields.keyword])
    if (!keyword || terms.has(keyword.toLowerCase())) continue
    terms.add(keyword.toLowerCase())
    const title = source === 'bilibili' ? word(row.show_name) : undefined
    const badge = sourceBadge[source](row)
    result.push({keyword, title: title ?? keyword, ...(badge ? {badge} : {})})
    if (result.length === fields.max) break
  }
  if (!result.length) throw new Error('热搜数据暂时不可用')
  return result
}

export function hotChart(source, layout, request) {
  return function activate(sdk) {
    let saved
    let failedUntil = 0
    let pending
    let visible = false

    async function publish(status, items = []) {
      await sdk.views.publishSlot(CHART, {
        status,
        layout,
        rows: items.map(({keyword, title, badge}, rank) => ({
          id: String(rank + 1), title, ...(badge ? {badge} : {}),
          action: {command: 'search', args: keyword}
        })),
        ...(['stale', 'error'].includes(status) ? {
          message: status === 'stale' ? '暂时无法刷新，已显示上次榜单' : '热搜暂时不可用',
          retry: {command: 'refresh'}
        } : {})
      })
    }

    async function update(signal) {
      if (!saved) {
        const [cached] = await sdk.storage.get([CHART]).catch(() => [])
        const value = cached?.value
        if (Array.isArray(value?.items) && Number.isSafeInteger(value.fetchedAt) && value.fetchedAt <= Date.now()) saved = value
      }
      if (signal.aborted) return
      const now = Date.now()
      if (saved && now - saved.fetchedAt < FRESH_MS) return publish('ready', saved.items)
      if (now < failedUntil) return publish(saved ? 'stale' : 'error', saved?.items)
      await publish(saved ? 'stale' : 'loading', saved?.items)
      try {
        const response = await request(sdk, {signal})
        if (signal.aborted) return
        if (response.status !== 200) throw new Error('热搜请求失败')
        saved = {fetchedAt: Date.now(), items: parseChart(source, response.data)}
        failedUntil = 0
        await sdk.storage.commit({set: {[CHART]: saved}}).catch(() => undefined)
      } catch (error) {
        if (signal.aborted) return
        failedUntil = Math.max(Date.now() + RETRY_MS, Number(error?.retryAtMs) || 0)
        return publish(saved ? 'stale' : 'error', saved?.items)
      }
      if (!signal.aborted) return publish('ready', saved.items)
    }

    function refresh() {
      if (!visible) return
      if (!pending || pending.controller.signal.aborted) {
        const controller = new AbortController()
        const result = update(controller.signal).finally(() => {
          if (pending?.controller === controller) pending = undefined
        })
        pending = {controller, result}
      }
      return pending.result
    }

    sdk.commands.bind('search', query => {
      if (word(query)) return sdk.workspace.open({kind: 'search', query})
    })
    sdk.commands.bind('refresh', refresh)
    sdk.views.on('slotVisibilityChanged', ({value}) => {
      if (value.id !== CHART) return
      visible = value.visible
      if (visible) return refresh()
      pending?.controller.abort()
    })
  }
}
