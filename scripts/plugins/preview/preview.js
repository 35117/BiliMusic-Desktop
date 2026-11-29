const device = document.querySelector('#device')
const theme = document.querySelector('#theme')
const scenario = document.querySelector('#scenario')
const reload = document.querySelector('#reload')
const manifestStatus = document.querySelector('#manifest-status')
const frame = document.querySelector('#device-frame')
const heading = document.querySelector('#frame-heading')
const preview = document.querySelector('#preview')
const actionEvent = document.querySelector('#action-event')

const providerNames = {bilibili: 'B 站', qq: 'QQ 音乐', netease: '网易云音乐'}
const sampleRanks = [{keyword: '流星沿公路落下', badge: 'hot'}, {keyword: '清晨散步歌单', badge: 'new'}, {keyword: '用一盏灯和一张旧唱片布置卧室一角，独处时也可以慢慢听音乐', badge: 'rising'}, {keyword: '独立乐队现场合集', badge: 'viral'}, {keyword: '城市里的鸟鸣'}, {keyword: '雨声中的爵士钢琴'}]
const badgeLabels = {hot: '热', new: '新', rising: '↑', viral: '爆'}
let manifest

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function button(className, text, onClick) {
  const node = element('button', className, text)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function mockAction(action, value) {
  actionEvent.textContent = `${action}(${JSON.stringify(value)})`
}

function rankItem({keyword, badge}, index) {
  const item = element('li')
  const action = button('', '', () => mockAction('search', keyword))
  action.title = keyword
  const rank = element('span', 'explore-rank', `${index + 1}`)
  rank.setAttribute('aria-hidden', 'true')
  const copy = element('span', 'explore-rank-copy')
  copy.appendChild(element('span', 'explore-word', keyword))
  if (badge) {
    const mark = element('span', 'explore-hot-badge', badgeLabels[badge])
    mark.dataset.badge = badge
    copy.appendChild(mark)
  }
  action.append(rank, copy)
  item.appendChild(action)
  return item
}

function renderMockState(section) {
  if (scenario.value === 'ready') return true
  const messages = {
    loading: '正在读取示例数据…',
    stale: '正在显示上次更新的示例数据',
    empty: '这次没有返回条目',
    offline: '暂时无法获取示例数据'
  }
  const message = element('p', 'explore-hot-status', messages[scenario.value])
  message.setAttribute('role', 'status')
  section.appendChild(message)
  if (scenario.value === 'offline') {
    section.appendChild(
      button('explore-hot-action', '重试', () => {
        scenario.value = 'ready'
        render()
        preview.querySelector('button')?.focus()
      })
    )
  }
  return scenario.value === 'stale'
}

function renderRanks(provider) {
  const group = element('section', 'explore-hot')
  const chart = element('section', 'explore-hot-board')
  chart.dataset.source = provider
  chart.appendChild(element('h2', '', `${providerNames[provider]}热搜`))
  if (renderMockState(chart)) {
    const ranks = element('ol', 'explore-ranks')
    ranks.append(...sampleRanks.map(rankItem))
    chart.appendChild(ranks)
  }
  group.appendChild(chart)
  preview.appendChild(group)
}

function renderRecommendation(provider) {
  const title = provider === 'bilibili' ? 'B 站推荐' : '每日推荐'
  const group = element('section', 'explore-hot')
  if (renderMockState(group)) {
    const card = button('explore-card', '', () => mockAction('openRecommendation', provider))
    const mark = element('span', 'explore-card-mark', '♫')
    mark.setAttribute('aria-hidden', 'true')
    const copy = element('span', 'explore-card-copy')
    copy.append(element('strong', '', title), element('small', '', '示例歌曲《晴天的和弦》'))
    card.append(mark, copy)
    group.appendChild(card)
  }
  preview.appendChild(group)
}

function renderTheme(accent) {
  const card = element('section', 'explore-hot-board')
  const sample = element('div', 'theme-sample')
  const swatch = element('span', 'theme-swatch')
  swatch.style.backgroundColor = accent
  swatch.setAttribute('aria-hidden', 'true')
  sample.append(swatch, element('span', '', accent.toUpperCase()))
  card.appendChild(element('h2', '', '正在播放'))
  card.appendChild(element('p', '', '午夜过站'))
  card.appendChild(sample)
  card.appendChild(button('preview-play', '播放', () => mockAction('play', '午夜过站')))
  preview.appendChild(card)
}

function render() {
  frame.dataset.layout = device.value
  document.documentElement.dataset.theme = theme.value
  preview.replaceChildren()
  const contribution = manifest?.contribution
  const isTheme = contribution?.kind === 'theme'
  scenario.disabled = isTheme
  heading.textContent = isTheme ? '外观' : '探索'
  if (contribution?.kind === 'rankedList') renderRanks(contribution.provider)
  if (contribution?.kind === 'recommendation') renderRecommendation(contribution.provider)
  if (isTheme) renderTheme(contribution.tokens.accent)
}

async function loadManifest() {
  reload.disabled = true
  manifestStatus.removeAttribute('data-error')
  manifestStatus.textContent = '正在读取声明…'
  actionEvent.textContent = '页面操作将显示在这里'
  try {
    const response = await fetch('/manifest.json', {cache: 'no-store'})
    const result = await response.json()
    if (!response.ok) throw new Error(result.error)
    manifest = result
    manifestStatus.textContent = `${manifest.id} v${manifest.version}`
  } catch (error) {
    manifest = undefined
    manifestStatus.setAttribute('data-error', '')
    manifestStatus.textContent = error instanceof Error ? error.message : '无法读取插件声明。'
  } finally {
    reload.disabled = false
    render()
  }
}

function targetIndex(key, index, columns) {
  switch (key) {
    case 'ArrowUp':
      return index - columns
    case 'ArrowDown':
      return index + columns
    case 'ArrowLeft':
      return index % columns > 0 ? index - 1 : -1
    case 'ArrowRight':
      return index % columns < columns - 1 ? index + 1 : -1
    default:
      return index
  }
}

frame.addEventListener('keydown', event => {
  if (device.value !== 'large' || !event.key.startsWith('Arrow')) return
  const ranks = event.target.closest('.explore-ranks')
  if (!ranks) return
  const entries = Array.from(ranks.querySelectorAll('button'))
  const index = entries.indexOf(event.target)
  if (index < 0) return
  const columns = manifest?.contribution.provider === 'bilibili' ? 2 : 1
  entries[targetIndex(event.key, index, columns)]?.focus()
  event.preventDefault()
})

for (const control of [device, theme, scenario]) control.addEventListener('change', render)
reload.addEventListener('click', () => void loadManifest())
void loadManifest()
