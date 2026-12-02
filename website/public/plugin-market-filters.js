export const marketSorts = new Map([
  ['recommended', '综合'],
  ['rating', '高评分'],
  ['popular', '热门']
])

export const marketPlatforms = new Map([
  ['', '全部平台'],
  ['macos', 'macOS'],
  ['windows', 'Windows'],
  ['linux', 'Linux'],
  ['ios', 'iOS'],
  ['android', 'Android'],
  ['car', '车机 / TV'],
  ['harmony', '鸿蒙']
])

export function readMarketFilters(search, categories, maxLength = 120) {
  const params = new URLSearchParams(search)
  const sort = params.get('sort')
  const category = params.get('category')
  const platform = params.get('platform')
  return {
    q: (params.get('q') ?? '').slice(0, maxLength),
    sort: marketSorts.has(sort) ? sort : 'recommended',
    category: categories.has(category) ? category : '',
    platform: marketPlatforms.has(platform) ? platform : ''
  }
}

export function marketSearchParams({q, sort, category, platform}) {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (sort !== 'recommended') params.set('sort', sort)
  if (category) params.set('category', category)
  if (platform) params.set('platform', platform)
  const search = params.toString()
  return search ? `?${search}` : ''
}

export function filterMarketPlugins(plugins, {q, sort, category, platform}, stats) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const compact = terms.join('')
  const matched = plugins.filter(plugin => {
    if (category && category !== plugin.category) return false
    if (platform && !plugin.releases.some(release => release.platforms.includes(platform))) return false
    const fields = [plugin.id, plugin.name, plugin.description, plugin.author, plugin.publisher.name, ...plugin.keywords].map(field => field.toLowerCase())
    const text = fields.join(' ')
    return terms.every(word => text.includes(word)) || fields.some(field => field.replace(/\s+/g, '').includes(compact))
  })
  if (!stats || sort === 'recommended') return matched
  if (sort === 'popular') {
    const downloads = id => {
      const value = stats.counts[id]
      return Number.isSafeInteger(value) && value >= 0 ? value : 0
    }
    return matched.sort((a, b) => downloads(b.id) - downloads(a.id))
  }
  const rating = id => {
    const value = stats.ratings[id]
    return value && Number.isSafeInteger(value.count) && value.count > 0 && Number.isFinite(value.average) && value.average >= 1 && value.average <= 5 ? value : {average: 0, count: 0}
  }
  return matched.sort((a, b) => {
    const first = rating(a.id)
    const second = rating(b.id)
    return second.average - first.average || second.count - first.count
  })
}
