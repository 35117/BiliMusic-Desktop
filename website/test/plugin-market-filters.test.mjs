import assert from 'node:assert/strict'
import test from 'node:test'
import {filterMarketPlugins, marketSearchParams, readMarketFilters} from '../public/plugin-market-filters.js'

const categories = new Map([
  ['theme', '外观'],
  ['tool', '工具']
])
const plugin = (id, category = 'theme', platforms = ['car']) => ({id, name: id, description: '', author: 'demo', publisher: {name: 'Demo'}, keywords: ['主题'], category, releases: [{platforms}]})

test('query state round trips and invalid values fall back to the market defaults', () => {
  const filters = {q: '演示 主题', sort: 'rating', category: 'theme', platform: 'car'}
  assert.deepEqual(readMarketFilters(marketSearchParams(filters), categories), filters)
  const defaults = readMarketFilters('?sort=newest&category=unknown&platform=web', categories)
  assert.deepEqual(defaults, {q: '', sort: 'recommended', category: '', platform: ''})
  assert.equal(marketSearchParams(defaults), '')
  assert.equal(readMarketFilters('?q=12345', categories, 3).q, '123')
})

test('market filters combine query, available categories, target platforms and both statistics sorts', () => {
  const [unrated, popular, tie, top, bad, windows, tool] = [plugin('demo.unrated'), plugin('demo.popular'), plugin('demo.tie'), plugin('demo.top'), plugin('demo.malformed'), plugin('demo.windows', 'theme', ['windows']), plugin('demo.tool', 'tool')]
  const entries = [unrated, popular, tie, top, bad, windows, tool]
  const stats = {
    counts: {[popular.id]: 25, [top.id]: 8, [tool.id]: 2, [bad.id]: -1},
    ratings: {[popular.id]: {average: 4, count: 2}, [tie.id]: {average: 4, count: 3}, [top.id]: {average: 5, count: 1}, [bad.id]: {average: 20, count: 1}}
  }
  const filters = readMarketFilters('?q=demo+主题&category=theme&platform=car', categories)
  assert.deepEqual(filterMarketPlugins(entries, filters), entries.slice(0, 5))
  assert.deepEqual(filterMarketPlugins(entries, {...filters, sort: 'rating'}, stats), [top, tie, popular, unrated, bad])
  assert.deepEqual(filterMarketPlugins(entries, {...filters, sort: 'popular'}, stats), [popular, top, unrated, tie, bad])
})
