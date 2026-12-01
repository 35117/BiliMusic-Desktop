import {createArtworkObserver, view} from '@bilimusic/plugin-sdk/view'
import {replaceContent} from '../../shared/replace-content.mjs'

const nodes = Object.create(null)
for (const node of document.querySelectorAll('[id]')) nodes[node.id] = node
const actionsBySong = new Map()
let revision = 0
let connection = ''
let sources = []
let replacement
let replacementOperation = 0
let matchingRevision
let matchingTimer
let managementAction
let openMenu

const icons = {
  play: ['M7 5.2v13.6c0 .8.9 1.3 1.6.9l10.8-6.8c.7-.4.7-1.4 0-1.8L8.6 4.3C7.9 3.9 7 4.4 7 5.2Z'],
  more: ['M5 12h.01M12 12h.01M19 12h.01'],
  music: ['M9 18V5l11-2v13M9 18c0 1.1-1.3 2-3 2s-3-.9-3-2 1.3-2 3-2 3 .9 3 2Zm11-2c0 1.1-1.3 2-3 2s-3-.9-3-2 1.3-2 3-2 3 .9 3 2Z'],
  plus: ['M12 5v14M5 12h14'],
  list: ['M4 6h16M4 12h12M4 18h7m8-4v8m-4-4h8'],
  refresh: ['M20 7v5h-5M4 17v-5h5m9-5A7 7 0 0 0 6 6l-2 6m2 5a7 7 0 0 0 12 1l2-6'],
  repeat: ['m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3'],
  close: ['M6 6l12 12M18 6 6 18'],
  check: ['m5 12 4 4L19 6'],
  search: ['M20 20l-4.3-4.3', 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z'],
  down: ['m6 9 6 6 6-6'],
  clock: ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z', 'M12 6v6l4 2'],
  calendar: ['M7 3v4m10-4v4M3 10h18m0 8v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3', 'm17 19-3.3-3.2a1.8 1.8 0 0 1 2.6-2.5l.7.7.7-.7a1.8 1.8 0 0 1 2.6 2.5L17 19Z']
}

function icon(name, size = 16) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [key, value] of Object.entries({'width': size, 'height': size, 'viewBox': '0 0 24 24', 'fill': name === 'play' ? 'currentColor' : 'none', 'stroke': 'currentColor', 'stroke-width': name === 'more' ? 3 : 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'})) svg.setAttribute(key, value)
  for (const path of icons[name]) {
    const child = document.createElementNS(ns, 'path')
    child.setAttribute('d', path)
    svg.append(child)
  }
  return svg
}

function element(tag, content, className) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (content) node.textContent = content
  return node
}

function button(label, action, className, glyph, errorNode) {
  const node = element('button', label, className)
  node.type = 'button'
  if (glyph) node.prepend(icon(glyph))
  node.addEventListener('click', () => void run(node, action, errorNode))
  return node
}

function setNotice(message = '', {retry = false, confirm = false} = {}) {
  nodes.status.textContent = message
  nodes.notice.hidden = !message
  nodes.notice.dataset.tone = retry || confirm ? 'alert' : 'quiet'
  nodes.retry.hidden = !retry
  nodes.confirm.hidden = !confirm
  nodes.keep.hidden = !confirm
}

async function run(node, action, errorNode) {
  const token = revision
  if (node) {
    node.disabled = true
    node.dataset.running = 'true'
  }
  try { await action() }
  catch (error) {
    if (token === revision) {
      const message = error?.code === 'rate_limited' ? '请求较多，请稍后重试。' : error?.message || '操作失败，请重试。'
      if (errorNode) errorNode.textContent = message
      else if (error?.code !== 'user_cancelled') setNotice(message, {retry: Boolean(connection)})
    }
  } finally {
    if (node) {
      delete node.dataset.running
      node.disabled = false
    }
    syncControls()
  }
}

function syncControls() {
  const total = actionsBySong.size
  const matched = [...actionsBySong.values()].filter(item => item.matched).length
  nodes['match-count'].textContent = total ? `${matched} / ${total} 首已匹配` : ''
  nodes['track-notice'].textContent = matched < total ? '播放全部时会跳过尚未匹配的歌曲。' : ''
  nodes['track-notice'].hidden = matched === 0 || matched === total
  for (const node of [nodes.play, nodes.queue, nodes.playlist, nodes.match]) {
    if (!node.dataset.running) node.disabled = node === nodes.match ? total === matched : !matched
  }
}

function updateMatch(row, title, available, pending = false) {
  row.matched = available
  row.item.dataset.state = available ? 'matched' : pending ? 'pending' : 'missing'
  replaceContent(row.badge, ...(available ? [icon('check', 12), '已匹配'] : pending ? [icon('clock', 12), '待匹配'] : ['未找到']))
  row.matchTitle.hidden = !title || !available
  row.matchTitle.title = title || ''
  row.matchTitle.textContent = title || ''
}

function paintMatch(id, title, available) {
  const row = actionsBySong.get(id)
  if (!row) return
  if (available && (!row.matched || row.matchTitle.textContent !== title) &&
    (!row.albumCover || !row.cover.querySelector('img'))) observeSongCover(row.cover, id)
  updateMatch(row, title, available)
  syncControls()
}

function scheduleMatch(delay = 700) {
  clearTimeout(matchingTimer)
  const token = matchingRevision
  if (token === undefined || token !== revision || document.hidden || nodes.match.dataset.running || nodes.choices.open) return
  matchingTimer = setTimeout(async () => {
    if (token !== revision || document.hidden || nodes.match.dataset.running || nodes.choices.open) return
    try {
      const result = await view.request('matchNext', null)
      if (token !== revision || matchingRevision !== token) return
      if (result.id) paintMatch(result.id, result.title, result.matched)
      if (result.more) scheduleMatch(result.retryAt ? Math.min(600_000, Math.max(delay, result.retryAt - Date.now())) : 700)
      else matchingRevision = undefined
    } catch { /* Explicit matching stays available after the view or bridge is interrupted. */ }
  }, delay)
}

function collapseMenus(except) {
  if (openMenu && openMenu !== except) openMenu.open = false
  openMenu = except
}

function configureMenu(menu) {
  menu.addEventListener('toggle', () => {
    if (menu.open) collapseMenus(menu)
    else if (openMenu === menu) openMenu = undefined
  })
  menu.addEventListener('click', event => {
    if (event.target.closest('button')) {
      menu.open = false
      if (!document.querySelector('dialog[open]')) menu.querySelector('summary')?.focus({preventScroll: true})
    }
  })
}

function renderSources() {
  const hadFocus = nodes.sources.contains(document.activeElement)
  const currentLabel = sources.find(row => row.ref === connection)?.label ?? ''
  nodes['current-source'].textContent = currentLabel
  nodes['current-source'].title = currentLabel
  nodes['source-strip'].hidden = !connection
  nodes.hero.hidden = !connection
  nodes['connect-state'].hidden = Boolean(connection)
  const chips = sources.map(row => {
    const chip = button('', async () => {
      if (connection === row.ref) return
      const previous = connection
      connection = row.ref
      const token = ++revision
      matchingRevision = undefined
      clearTimeout(matchingTimer)
      renderSources()
      show([], false)
      setNotice('正在读取每日推荐…')
      try { await view.request('select', {connection: row.ref}) }
      catch (error) {
        if (token !== revision) return
        connection = previous
        renderSources()
        await load()
        if (revision === token + 1) setNotice(error?.message || '暂时无法切换推荐源。', {retry: true})
        return
      }
      if (token === revision) await load()
    }, 'recommendation-source-chip')
    chip.append(icon('music', 14), element('span', row.label))
    chip.title = row.label
    chip.setAttribute('aria-pressed', String(row.ref === connection))
    return chip
  })
  replaceContent(nodes.sources, ...chips)
  if (hadFocus) chips.find(chip => chip.getAttribute('aria-pressed') === 'true')?.focus({preventScroll: true})
}

function setSources(rows) {
  sources = rows
  connection = rows.find(row => row.preferred)?.ref ?? rows[0]?.ref ?? ''
  renderSources()
  if (!connection) setNotice()
}

function setDate(value) {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(value ?? '')
  if (!match) return
  const [, month, day] = match
  nodes.date.dateTime = value
  nodes.date.setAttribute('aria-label', `${month} 月 ${day} 日`)
  nodes['date-day'].textContent = day
  nodes['date-month'].textContent = `/ ${month}`
}

function formatDuration(value) {
  if (!Number.isFinite(value) || value <= 0) return '--:--'
  const seconds = Math.floor(value / 1000)
  const minutes = Math.floor(seconds / 60)
  const remain = String(seconds % 60).padStart(2, '0')
  return minutes < 60 ? `${minutes}:${remain}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remain}`
}

const coverObserver = createArtworkObserver()

function observeSongCover(cover, id) {
  let references
  coverObserver.observe(cover, async signal => references ??= await view.request('cover', id, {signal}))
}

async function playSong(song) {
  const token = revision
  const count = await view.request('play', {id: song.id})
  if (token !== revision) return
  setNotice(count ? '' : '没有匹配到可播放的视频。')
}

function show(rows, ready) {
  coverObserver.disconnect()
  collapseMenus()
  actionsBySong.clear()
  const fragment = document.createDocumentFragment()
  rows.forEach((item, index) => {
    const li = element('li')
    const play = button('', () => playSong(item), 'recommendation-play')
    play.append(element('span', String(index + 1)), icon('play', 14))
    play.setAttribute('aria-label', `播放 ${item.title}`)
    const cover = element('span', '', 'recommendation-cover')
    cover.setAttribute('aria-hidden', 'true')
    cover.append(icon('music', 17))
    if (item.cover || item.bvid) observeSongCover(cover, item.id)
    const title = element('strong', item.title)
    title.title = item.title
    const credit = element('small', [item.artists?.join(' / ') || '歌手未知', item.album].filter(Boolean).join(' · '))
    credit.title = credit.textContent
    const info = element('div', '', 'recommendation-song')
    info.append(title, credit)
    const badge = element('span', '', 'recommendation-badge')
    const matchTitle = element('small')
    const match = element('div', '', 'recommendation-match')
    match.append(badge, matchTitle)

    const menu = element('details', '', 'action-menu')
    const trigger = element('summary', '', 'row-action')
    trigger.setAttribute('aria-label', `${item.title} 的歌曲操作`)
    trigger.title = '歌曲操作'
    trigger.append(icon('more', 17))
    const options = element('div', '', 'action-menu-panel')
    options.append(button('加入队列', async () => {
      const token = revision
      const count = await view.request('queue', {id: item.id})
      if (token === revision) setNotice(count ? '已加入队列。' : '没有匹配到可加入队列的视频。')
    }, '', 'list'), button('匹配歌曲', async () => {
      const token = revision
      const result = await view.request('match', {id: item.id})
      if (token === revision) paintMatch(item.id, result?.title, Boolean(result))
    }, '', 'repeat'))
    menu.append(trigger, options)
    configureMenu(menu)
    const replace = element('button', '', 'row-action')
    replace.type = 'button'
    replace.append(icon('repeat'))
    replace.addEventListener('click', () => openReplacement(item, matchTitle.textContent))
    replace.setAttribute('aria-label', `为 ${item.title} 更换 B 站视频`)
    replace.title = '更换 B 站视频'
    const actions = element('div', '', 'recommendation-row-actions')
    actions.append(menu, replace)
    const row = {item: li, cover, albumCover: Boolean(item.cover), badge, matchTitle, matched: false}
    updateMatch(row, item.videoTitle, Boolean(item.bvid), !item.bvid)
    actionsBySong.set(item.id, row)
    li.append(play, cover, info, match, element('span', formatDuration(item.durationMs), 'recommendation-duration'), actions)
    li.addEventListener('dblclick', event => {
      if (!event.target.closest('button, summary')) void run(null, () => playSong(item))
    })
    fragment.append(li)
  })
  replaceContent(nodes.songs, fragment)
  nodes.tracks.hidden = !ready
  nodes['song-count'].textContent = `${rows.length} 首`
  nodes['no-songs'].hidden = rows.length > 0
  syncControls()
}

async function load(force = false, confirmEmpty = false) {
  const token = ++revision
  if (nodes.choices.open) nodes.choices.close()
  matchingRevision = undefined
  clearTimeout(matchingTimer)
  if (!connection) { show([], false); setNotice(); return }
  if (!force) show([], false)
  setNotice('正在读取每日推荐…')
  let result
  try { result = await view.request('load', {connection, force, confirmEmpty}) }
  catch (error) {
    if (token === revision) setNotice(error?.message || '暂时无法获取推荐。', {retry: true})
    return
  }
  if (token !== revision) return
  setDate(result.day)
  const message = {
    ready: '', stale: '当前无法更新，正在显示上次加载的推荐。', empty: '',
    confirm_empty: '推荐源今天没有返回歌曲。保留现有列表，还是清空今天的推荐？',
    rate_limited: '刷新较频繁，请稍后重试。', auth_required: '推荐源登录已失效，需要重新登录。',
    verification_required: '推荐源要求安全验证，请稍后重试或重新登录。'
  }[result.status] ?? '暂时无法获取推荐。'
  const status = result.status
  const requiresLogin = status === 'auth_required' || status === 'verification_required'
  nodes.retry.textContent = requiresLogin ? '重新登录' : '重试'
  setNotice(message, {retry: Boolean(message) && status !== 'confirm_empty', confirm: status === 'confirm_empty'})
  show(result.items, result.items.length > 0 || status === 'ready' || status === 'empty')
  if (status === 'ready' && result.items.some(item => !item.bvid)) {
    matchingRevision = token
    scheduleMatch()
  }
}

function replacementIsOpen(current) {
  return Boolean(current && replacement === current && current.revision === revision && nodes.choices.open)
}

function replaceRequest(current, action, input = {}) {
  return view.request(action, {id: current.song.id, operation: current.operation, ...input})
}

function replacementError(message = '') {
  nodes['search-error'].textContent = message
  nodes['search-error'].hidden = !message
}

function syncReplacementControls() {
  const {saving, busy, cursor} = replacement ?? {}
  nodes['clear-query'].hidden = !nodes.query.value
  nodes['clear-query'].disabled = Boolean(saving)
  nodes.query.disabled = Boolean(saving)
  nodes['submit-search'].disabled = Boolean(busy || saving || !nodes.query.value.trim())
  nodes['more-results'].hidden = !cursor
  nodes['more-results'].disabled = Boolean(busy || saving)
  nodes['close-choices'].disabled = Boolean(saving)
  nodes['cancel-choices'].disabled = Boolean(saving)
  nodes['replacement-saving'].hidden = !saving
  for (const action of nodes.results.querySelectorAll('button')) action.disabled = Boolean(busy || saving || action.dataset.selected)
}

function replaceButton(label, name, title, className, callback) {
  const control = element('button', '', className)
  control.type = 'button'
  control.append(icon(name, 16))
  if (label) control.append(element('span', label))
  control.setAttribute('aria-label', title)
  control.title = title
  control.addEventListener('click', callback)
  return control
}

const originArtwork = createArtworkObserver()
const resultCoverObserver = createArtworkObserver({root: nodes['replacement-scroll'], rootMargin: '64px'})

function openReplacement(song, videoTitle) {
  clearTimeout(matchingTimer)
  replacement = {song, revision}
  nodes['replacement-title'].textContent = song.title
  nodes['replacement-artist'].textContent = [song.artists?.join(' / ') || '歌手未知', song.durationMs > 0 && formatDuration(song.durationMs)].filter(Boolean).join(' · ')
  const currentVideo = videoTitle || song.videoTitle || song.bvid
  nodes['replacement-current'].textContent = currentVideo ? `当前视频：${currentVideo}` : ''
  nodes['replacement-current'].title = currentVideo || ''
  nodes['replacement-current'].hidden = !currentVideo
  replaceContent(nodes['replacement-cover'], icon('music', 21))
  nodes.query.value = [song.title, song.artists?.[0]].filter(Boolean).join(' ').slice(0, nodes.query.maxLength)
  nodes.choices.showModal()
  nodes.query.focus({preventScroll: true})
  if (song.cover || song.bvid) {
    originArtwork.observe(nodes['replacement-cover'], signal => view.request('cover', song.id, {signal}))
  }
  void searchReplacement()
}

async function runReplacement(current, operation) {
  if (!replacementIsOpen(current) || current.busy || current.saving) return
  current.busy = true
  replacementError()
  syncReplacementControls()
  try { await operation() }
  catch (error) {
    if (replacementIsOpen(current) && error?.code !== 'cancelled') {
      replacementError(error?.code === 'rate_limited' ? '请求较多，请稍后重试。' : error?.message || '操作失败，请重试。')
    }
  } finally {
    current.busy = false
    if (replacementIsOpen(current)) syncReplacementControls()
  }
}

function formatPlayCount(value) {
  if (!Number.isFinite(value) || value < 0) return ''
  const [unit, size] = value >= 100_000_000 ? ['亿', 100_000_000] : value >= 10_000 ? ['万', 10_000] : ['', 1]
  return `${(value / size).toFixed(size === 1 ? 0 : 1).replace(/\.0$/, '')}${unit} 次播放`
}

function appendReplacementResult(current, item) {
  const result = element('li', '', 'replacement-result')
  const row = element('div', '', 'replacement-video')
  const parts = element('div', '', 'replacement-parts')
  parts.hidden = true
  const select = replaceButton('选择', 'check', `选择视频 ${item.title}`, 'replacement-select', () => void resolveReplacement(current, item, parts, false))
  const preview = replaceButton('', 'play', `试听 ${item.title}`, 'replacement-preview', () => void resolveReplacement(current, item, parts, true))
  preview.firstChild.classList.add('replacement-preview-icon')
  const art = element('span', '', 'replacement-art')
  art.setAttribute('aria-hidden', 'true')
  art.append(icon('play', 18))
  preview.prepend(art)
  const copy = element('div', '', 'replacement-copy')
  const title = element('strong', item.title)
  title.title = item.title
  copy.append(title)
  if (item.uploader) copy.append(element('span', item.uploader))
  const facts = [formatPlayCount(item.playCount), item.durationMs > 0 && formatDuration(item.durationMs)].filter(Boolean)
  if (facts.length) copy.append(element('small', facts.join(' · ')))
  row.append(preview, copy, select)
  result.append(row, parts)
  nodes.results.append(result)
  if (item.artwork) resultCoverObserver.observe(art, async () => item.artwork)
}

async function searchReplacement(append = false) {
  const current = replacement
  const query = nodes.query.value.trim()
  if (!current || (append ? !current.cursor : !query)) return
  await runReplacement(current, async () => {
    if (!append) {
      current.operation = ++replacementOperation
      current.cursor = undefined
      current.expanded = undefined
      resultCoverObserver.disconnect()
      replaceContent(nodes.results)
      nodes['replacement-scroll'].scrollTop = 0
    }
    nodes['search-status'].textContent = '正在搜索…'
    nodes.results.setAttribute('aria-busy', 'true')
    try {
      const result = await replaceRequest(current, 'search', append ? {cursor: current.cursor} : {query})
      if (!replacementIsOpen(current)) return
      current.cursor = result.next
      for (const row of result.items) appendReplacementResult(current, row)
      nodes['search-status'].textContent = nodes.results.childElementCount ? '' : '没有找到视频，试试其他关键词。'
    } catch (error) {
      if (replacementIsOpen(current)) nodes['search-status'].textContent = ''
      throw error
    } finally {
      if (replacementIsOpen(current)) nodes.results.removeAttribute('aria-busy')
    }
  })
}

async function useReplacement(current, {ref}, preview) {
  if (preview) {
    await replaceRequest(current, 'preview', {ref})
    return
  }
  current.saving = true
  syncReplacementControls()
  try {
    const match = await replaceRequest(current, 'bind', {ref})
    if (!replacementIsOpen(current)) return
    Object.assign(current.song, {videoTitle: match.title, bvid: match.bvid, cid: match.cid})
    paintMatch(current.song.id, match.title, true)
    nodes.choices.close()
  } finally { current.saving = false }
}

function showReplacementParts(current, container, parts) {
  replaceContent(container, element('p', '选择分 P'))
  for (const part of parts) {
    const row = element('div', '', 'replacement-part')
    const preview = replaceButton('', 'play', `试听 ${part.title}`, 'replacement-part-preview', () => void runReplacement(current, () => useReplacement(current, part, true)))
    const title = element('strong', part.title)
    const copy = element('div', '', 'replacement-copy')
    copy.append(title)
    if (part.durationMs > 0) copy.append(element('small', formatDuration(part.durationMs)))
    const select = replaceButton(part.selected ? '已选' : '使用', 'check', part.selected ? `当前分 P ${part.title}` : `使用 ${part.title}`, 'replacement-select', () => void runReplacement(current, () => useReplacement(current, part, false)))
    if (part.selected) select.dataset.selected = 'true'
    row.append(preview, copy, select)
    container.append(row)
  }
  container.hidden = false
}

function resolveReplacement(current, item, container, preview) {
  return runReplacement(current, async () => {
    const previous = current.expanded
    current.expanded = container
    if (previous) previous.hidden = true
    const parts = await replaceRequest(current, 'parts', {candidate: item.candidate, preview})
    if (!replacementIsOpen(current)) return
    if (!parts.length) {
      replacementError('这个视频暂时没有可用的分 P。')
    } else if (parts.length > 1) {
      showReplacementParts(current, container, parts)
    } else if (!preview) await useReplacement(current, parts[0], false)
  })
}

nodes['search-form'].addEventListener('submit', event => {
  event.preventDefault()
  void searchReplacement()
})
nodes.query.addEventListener('input', syncReplacementControls)
nodes['clear-query'].addEventListener('click', () => {
  nodes.query.value = ''
  syncReplacementControls()
  nodes.query.focus()
})
nodes['more-results'].addEventListener('click', () => void searchReplacement(true))
for (const id of ['close-choices', 'cancel-choices']) nodes[id].addEventListener('click', () => nodes.choices.close())
nodes.choices.addEventListener('cancel', event => { if (replacement?.saving) event.preventDefault() })
nodes.choices.addEventListener('close', () => {
  if (nodes.choices.open) return
  const current = replacement
  replacement = undefined
  originArtwork.disconnect()
  resultCoverObserver.disconnect()
  if (current?.operation) void replaceRequest(current, 'closeReplacement').catch(() => undefined)
  scheduleMatch()
})

async function connectSource() {
  setSources(await view.request('connect', null))
  if (connection) await load()
}

nodes.connect.addEventListener('click', () => void run(nodes.connect, connectSource))
nodes['add-source'].addEventListener('click', () => void run(nodes['add-source'], connectSource))
nodes.manage.addEventListener('click', () => {
  nodes['source-label'].value = sources.find(row => row.ref === connection)?.label ?? ''
  nodes['source-status'].textContent = ''
  nodes['confirm-source'].hidden = true
  nodes['source-settings'].showModal()
})
nodes.rename.addEventListener('submit', event => {
  event.preventDefault()
  void run(event.submitter, async () => {
    setSources(await view.request('manageSource', {connection, action: 'rename', label: nodes['source-label'].value}))
    nodes['source-status'].textContent = '已保存显示名称。'
  }, nodes['source-status'])
})
for (const [id, action, text] of [['clear-source', 'clear', '清除后，该账号的推荐歌单缓存和匹配记录将重新加载。'], ['remove-source', 'remove', '确定移除该账号的推荐记录？重新登录后可以再次使用。']]) {
  nodes[id].addEventListener('click', () => {
    managementAction = action
    nodes['confirm-note'].textContent = text
    nodes['confirm-source'].hidden = false
    nodes['cancel-source'].focus()
  })
}
nodes['cancel-source'].addEventListener('click', () => { nodes['confirm-source'].hidden = true })
nodes['apply-source'].addEventListener('click', () => {
  void run(nodes['apply-source'], async () => {
    setSources(await view.request('manageSource', {connection, action: managementAction}))
    nodes['source-settings'].close()
    await load()
  }, nodes['source-status'])
})
nodes.refresh.addEventListener('click', () => void run(nodes.refresh, () => load(true)))
nodes.retry.addEventListener('click', () => void run(nodes.retry, nodes.retry.textContent === '重新登录' ? connectSource : () => load(true)))
nodes.confirm.addEventListener('click', () => void run(nodes.confirm, () => load(true, true)))
nodes.keep.addEventListener('click', () => setNotice())
nodes.match.addEventListener('click', () => {
  clearTimeout(matchingTimer)
  void run(nodes.match, async () => {
    setNotice('正在匹配推荐歌曲…')
    const token = revision
    const count = await view.request('matchAll', null)
    if (token === revision) setNotice(`已匹配 ${count} 首歌曲。`)
  }).finally(() => scheduleMatch())
})
for (const [id, message] of [['play', ''], ['queue', '已加入队列'], ['playlist', '已添加到歌单']]) {
  nodes[id].addEventListener('click', () => void run(nodes[id], async () => {
    const token = revision
    const count = await view.request(id, null)
    if (token === revision) setNotice(count ? (message ? `${message}（${count} 首）` : '') : '请先匹配歌曲。')
  }))
}

for (const [id, glyph] of [['play', 'play'], ['playlist', 'list'], ['queue', 'list'], ['refresh', 'refresh'], ['match', 'repeat'], ['manage', 'music'], ['add-source', 'plus']]) nodes[id].prepend(icon(glyph, id === 'play' ? 17 : 16))
for (const node of document.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon, node.dataset.icon === 'calendar' ? 28 : 18))
nodes.tools.querySelector('summary').append(icon('more', 19))
configureMenu(nodes.tools)
document.addEventListener('pointerdown', event => { if (!openMenu?.contains(event.target)) collapseMenus() })
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !openMenu) return
  event.preventDefault()
  openMenu.querySelector('summary')?.focus()
  collapseMenus()
})

const applyAppearance = appearance => { document.documentElement.dataset.mode = appearance.mode }
view.on('appearanceChanged', applyAppearance)
view.on('matched', ({id, title, available}) => paintMatch(id, title, available))
document.addEventListener('visibilitychange', () => scheduleMatch())
window.addEventListener('pagehide', () => {
  clearTimeout(matchingTimer)
  coverObserver.disconnect()
  originArtwork.disconnect()
  resultCoverObserver.disconnect()
}, {once: true})
void run(null, async () => {
  const context = await view.getContext()
  if (context.presentation === 'page') document.documentElement.dataset.presentation = 'page'
  applyAppearance(context.appearance)
  setSources(await view.request('sources', null))
  if (connection) await load()
})
