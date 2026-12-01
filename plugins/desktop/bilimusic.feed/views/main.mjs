import {createArtworkObserver, view} from '@bilimusic/plugin-sdk/view'
import {replaceContent} from '../../shared/replace-content.mjs'

const items = document.querySelector('#items')
const status = document.querySelector('#status')
const sentinel = document.querySelector('#sentinel')
const retry = document.querySelector('#retry')
const account = document.querySelector('#account')
const layoutButton = document.querySelector('#layout')
const refresh = document.querySelector('#refresh')
const picker = document.querySelector('#part-picker')
const parts = document.querySelector('#parts')
const closeParts = document.querySelector('#close-parts')

let generation = 0
let loading = false
let columns = 1
let layoutEdited = false
let lastControl
const displayed = new Set()
const covers = createArtworkObserver({rootMargin: '120px'})
const monthDay = new Intl.DateTimeFormat('zh-CN', {month: 'short', day: 'numeric'})
const playIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 11 7-11 7z"/></svg>'
const moreIcon = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.55"/><circle cx="12" cy="12" r="1.55"/><circle cx="19" cy="12" r="1.55"/></svg>'

function time(seconds) {
  const minutes = Math.floor(seconds / 60)
  const rest = String(seconds % 60).padStart(2, '0')
  if (minutes < 60) return minutes + ':' + rest
  return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + rest
}

function selectColumns(preference) {
  columns = preference === 2 ? 2 : 1
  items.dataset.columns = String(columns)
  const twoColumns = columns === 2
  layoutButton.setAttribute('aria-pressed', String(twoColumns))
  layoutButton.title = twoColumns ? '切换为单列' : '切换为双列'
}

function node(tag, className, content) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (content) element.textContent = content
  return element
}

async function action(kind, bvid) {
  try { return await view.request(kind, bvid) } catch (error) {
    if (error?.code !== 'user_cancelled') status.textContent = '暂时无法操作该视频，请稍后重试'
  }
}

function dismissParts() {
  if (picker.hidden) return
  picker.hidden = true
  replaceContent(parts)
  document.querySelector('main').inert = false
  lastControl?.focus()
  lastControl = undefined
}

async function play(item, control) {
  const token = generation
  const result = await action('play', item.bvid)
  if (token !== generation || !result) return
  if (result.status === 'unavailable') status.textContent = '暂时无法播放该视频'
  if (result.status !== 'choose_part') return
  replaceContent(parts)
  for (const [part, title] of result.parts.entries()) {
    const row = node('li')
    const choice = node('button', '', title || 'P' + String(part + 1))
    choice.type = 'button'
    choice.addEventListener('click', () => {
      dismissParts()
      void action('choose', {operation: result.operation, part})
    })
    row.append(choice)
    parts.append(row)
  }
  lastControl = control
  document.querySelector('main').inert = true
  picker.hidden = false
  parts.querySelector('button')?.focus()
}

function appendVideo(item) {
  if (displayed.has(item.bvid)) return
  displayed.add(item.bvid)
  const row = node('li')
  const open = node('button', 'video')
  open.type = 'button'
  open.addEventListener('click', () => { void play(item, open) })
  const thumbnail = node('span', 'cover')
  thumbnail.innerHTML = playIcon
  if (item.hasArtwork) {
    let reference
    covers.observe(thumbnail, async signal => reference ??= await view.request('cover', item.bvid, {signal}))
  }
  if (item.duration) thumbnail.append(node('span', 'duration', time(item.duration)))
  const details = node('span', 'details')
  const title = node('span', 'title', item.title)
  title.title = item.title
  const playCount = item.plays >= 10000 ? (item.plays / 10000).toFixed(1).replace(/\.0$/, '') + ' 万次播放'
    : item.plays ? item.plays + ' 次播放' : ''
  const published = item.date ? monthDay.format(item.date * 1000) : ''
  details.append(title, node('span', 'meta', [item.artist, playCount, published].filter(Boolean).join(' · ')))
  open.append(thumbnail, details)
  const actions = node('button', 'actions')
  actions.type = 'button'
  actions.innerHTML = moreIcon
  actions.setAttribute('aria-label', '更多操作：' + item.title)
  actions.addEventListener('click', () => { void action('actions', item.bvid) })
  row.append(open, actions)
  items.append(row)
}

const paginate = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) {
    paginate.unobserve(sentinel)
    void load()
  }
}, {rootMargin: '180px'})

function reset() {
  dismissParts()
  generation++
  loading = false
  covers.disconnect()
  displayed.clear()
  replaceContent(items)
  paginate.unobserve(sentinel)
}

const messages = {
  auth_required: '登录 B 站后即可查看个性化推荐',
  verification_required: '请完成 B 站账号验证后重新加载',
  rate_limited: 'B 站暂时限制了请求，请稍后再试',
  error: '暂时无法加载推荐',
  stale_context: 'B 站账号已切换，请重新加载',
  filtered: '本页没有可展示的视频，可以继续加载'
}

async function load(method = 'load') {
  if (loading) return
  loading = true
  const token = generation
  retry.hidden = true
  account.hidden = true
  status.textContent = '正在加载推荐…'
  try {
    const result = await view.request(method)
    if (token !== generation) return
    for (const item of result.items) appendVideo(item)
    status.textContent = messages[result.status] ?? (result.hasMore ? '' : displayed.size ? '已显示全部推荐' : '暂无推荐视频')
    account.hidden = result.status !== 'auth_required'
    if (result.status === 'ready' && result.hasMore) paginate.observe(sentinel)
    if (['error', 'rate_limited', 'stale_context', 'auth_required', 'verification_required', 'filtered'].includes(result.status)) {
      retry.textContent = result.status === 'filtered' ? '加载更多' : '重新加载'
      retry.hidden = false
    }
  } catch {
    if (token !== generation) return
    status.textContent = messages.error
    retry.textContent = '重新加载'
    retry.hidden = false
  } finally {
    if (token === generation) loading = false
  }
}

refresh.addEventListener('click', () => { reset(); void load('refresh') })
closeParts.addEventListener('click', dismissParts)
picker.addEventListener('click', event => { if (event.target === picker) dismissParts() })
picker.addEventListener('keydown', event => { if (event.key === 'Escape') dismissParts() })
retry.addEventListener('click', () => { void load() })
account.addEventListener('click', async () => {
  account.disabled = true
  try { await view.request('account') }
  catch { status.textContent = '暂时无法打开账号设置，请稍后重试' }
  finally { account.disabled = false }
})
layoutButton.addEventListener('click', () => {
  layoutEdited = true
  selectColumns(columns === 1 ? 2 : 1)
  void view.request('columns', columns).catch(() => undefined)
})
view.on('sessionChanged', () => { reset(); return load() })
const applyAppearance = appearance => {
  document.documentElement.dataset.mode = appearance.mode
  for (const [key, value] of Object.entries(appearance.variables ?? {})) {
    if (/^--[a-z0-9-]+$/.test(key)) document.documentElement.style.setProperty(key, value)
  }
}
view.getContext().then(({appearance, presentation}) => {
  if (presentation === 'page') document.documentElement.dataset.presentation = 'page'
  applyAppearance(appearance)
}).catch(() => undefined)
view.on('appearanceChanged', applyAppearance)
selectColumns(columns)
view.request('columns', 'load').then(preference => { if (!layoutEdited) selectColumns(preference) }).catch(() => undefined)
void load()
