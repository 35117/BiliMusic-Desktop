export const videoId = /^BV[0-9A-Za-z]{10}$/

function coverUrl(raw) {
  if (typeof raw !== 'string') return ''
  let path = raw
  if (/^https?:\/\//i.test(path)) path = path.slice(path.indexOf('//') + 2)
  else if (path.startsWith('//')) path = path.slice(2)
  else return ''
  const host = /^(i[0-2]\.hdslb\.com)\//i.exec(path)
  if (!host) return ''
  const tail = path.slice(host[1].length)
  if (!/^\/bfs\//i.test(tail)) return ''
  const name = tail.slice(5)
  const separator = name.lastIndexOf('.')
  if (separator <= 0) return ''
  const extension = name.slice(separator + 1).toLowerCase()
  if (!/^[a-z0-9/_-]+$/i.test(name.slice(0, separator)) || !['jpg', 'jpeg', 'png', 'webp'].includes(extension)) return ''
  return 'https://' + host[1].toLowerCase() + tail + '@320w_180h_1c.jpg'
}

function positiveNumber(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function parseFeed(body, page, previous = new Set()) {
  if (!Array.isArray(body?.item)) throw new Error('推荐数据暂时不可用')
  const seen = new Set(previous)
  const items = []
  for (const row of body.item) {
    if (row?.goto !== 'av' || row.is_ad === true || typeof row.bvid !== 'string' || !videoId.test(row.bvid)) continue
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    if (!title || seen.has(row.bvid)) continue
    seen.add(row.bvid)
    items.push({
      bvid: row.bvid,
      title: title.slice(0, 400),
      artist: typeof row.owner?.name === 'string' ? row.owner.name.slice(0, 120) : '',
      cover: coverUrl(row.pic),
      duration: positiveNumber(row.duration),
      plays: positiveNumber(row.stat?.view),
      date: row.pubdate <= 253402300799 ? positiveNumber(row.pubdate) : 0
    })
  }
  return {items, next: body.item.length && page < 1000 ? page + 1 : null, seen}
}
