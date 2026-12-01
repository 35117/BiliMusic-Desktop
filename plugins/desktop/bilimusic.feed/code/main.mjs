import {parseFeed, videoId} from './feed.mjs'

const VIEW = 'feed'
const MAX_EMPTY_PAGES = 4

function target(id) {
  return {kind: 'video', source: {provider: 'bilibili', videoId: id}}
}

function newWindow() {
  return {next: 1, seen: new Set(), covers: new Map(), pending: null, sequence: 0, selection: null, abort: new AbortController()}
}

export function activate(sdk) {
  const windows = new Map()
  let nextOperation = 0

  function windowData(instance) {
    if (!windows.has(instance)) windows.set(instance, newWindow())
    return windows.get(instance)
  }

  function reset(instance) {
    windows.get(instance)?.abort.abort()
    windows.delete(instance)
  }

  async function fetchPage(state) {
    const options = {signal: state.abort.signal}
    const connections = await sdk.accounts.list('bilibili', options)
    const connection = connections.find(item => item.state === 'connected')
    if (!connection) return {status: 'auth_required', items: [], hasMore: false}

    for (let read = 0; state.next !== null && read < MAX_EMPTY_PAGES; read++) {
      const page = state.next
      const response = await sdk.accounts.request({
        route: 'bilibili.personalized-feed', connection: connection.ref, query: {page}
      }, options)
      if (state.abort.signal.aborted) return {status: 'stale_context', items: [], hasMore: false}
      if (response.status !== 200) throw new Error('推荐请求失败')
      const result = parseFeed(response.data, page, state.seen)
      state.next = result.next
      state.seen = result.seen
      for (const item of result.items) if (item.cover) state.covers.set(item.bvid, item.cover)
      if (result.items.length) {
        return {
          status: 'ready',
          items: result.items.map(({cover, ...item}) => ({...item, hasArtwork: Boolean(cover)})),
          hasMore: state.next !== null
        }
      }
    }
    return {status: state.next === null ? 'empty' : 'filtered', items: [], hasMore: state.next !== null}
  }

  function load(state) {
    state.pending ??= fetchPage(state).catch(error => {
      const status = ['auth_required', 'rate_limited', 'verification_required', 'stale_context'].includes(error?.code) ? error.code : 'error'
      return {status, items: [], hasMore: false}
    }).finally(() => { state.pending = null })
    return state.pending
  }

  function itemId(value, state) {
    if (typeof value !== 'string' || !videoId.test(value) || !state.seen.has(value)) throw new Error('推荐项目已失效')
    return value
  }

  function play(track, collection) {
    return sdk.player.run({kind: 'play', tracks: [track.ref], ...(collection ? {collection: collection.ref} : {})})
  }

  sdk.commands.bind('open', () => sdk.views.open(VIEW))
  sdk.views.on('slotVisibilityChanged', ({value}) => {
    if (value.id === VIEW && value.visible) {
      return sdk.views.publishSlot(VIEW, {
        title: 'B 站推荐',
        description: '浏览为你推荐的视频',
        action: {command: 'open'}
      })
    }
  })
  sdk.views.on('closed', ({value}) => {
    if (value.id === VIEW) reset(value.instance)
  })
  sdk.accounts.on('sessionChanged', async () => {
    await Promise.allSettled([...windows.keys()].map(instance => {
      reset(instance)
      return sdk.views.post(instance, 'sessionChanged', null)
    }))
  })
  sdk.views.handle(VIEW, {
    load(_payload, instance) {
      return load(windowData(instance))
    },
    refresh(_payload, instance) {
      reset(instance)
      return load(windowData(instance))
    },
    open(id, instance) {
      return sdk.workspace.open(target(itemId(id, windowData(instance))))
    },
    account() {
      return sdk.workspace.open({kind: 'settings', section: 'account'})
    },
    async play(id, instance) {
      const state = windowData(instance)
      const selected = target(itemId(id, state))
      const operation = ++nextOperation
      state.sequence = operation
      state.selection = null
      const {capabilities} = await sdk.host.getInfo()
      if (state.abort.signal.aborted || operation !== state.sequence) return {status: 'unavailable'}
      if (!capabilities['catalog.search']?.granted || !capabilities['player.control']?.granted) {
        await sdk.workspace.open(selected)
        return {status: 'opened'}
      }
      const {tracks, collection} = await sdk.catalog.resolve({source: selected.source}, {signal: state.abort.signal})
      if (!tracks?.length || state.abort.signal.aborted || operation !== state.sequence) return {status: 'unavailable'}
      if (tracks.length === 1) {
        await play(tracks[0], collection)
        return {status: 'playing'}
      }
      state.selection = {operation, tracks, collection}
      return {status: 'choose_part', operation, parts: tracks.map(track => track.title)}
    },
    async choose(payload, instance) {
      const state = windowData(instance)
      const selection = state.selection
      if (!selection || selection.operation !== payload?.operation || !Number.isInteger(payload.part) || !selection.tracks[payload.part]) {
        throw new Error('分 P 选择已失效')
      }
      state.selection = null
      await play(selection.tracks[payload.part], selection.collection)
      return {status: 'playing'}
    },
    actions(id, instance) {
      return sdk.workspace.showActions({
        target: target(itemId(id, windowData(instance))),
        actions: ['open', 'openCollection', 'play', 'queue', 'playlist', 'bookmark', 'download']
      })
    },
    async cover(id, instance) {
      const state = windowData(instance)
      const url = state.covers.get(itemId(id, state))
      return url ? sdk.views.referenceArtwork({url}, {signal: state.abort.signal}) : null
    },
    async columns(preference) {
      if (preference === 'load') {
        const [saved] = await sdk.storage.get(['columns'])
        return saved?.value === 2 ? 2 : 1
      }
      if (preference !== 1 && preference !== 2) throw new Error('无效的推荐列表布局')
      await sdk.storage.commit({set: {columns: preference}})
      return preference
    }
  })
}
