export const videoId = /^BV[0-9A-Za-z]{10}$/

const coverPath = /^(?:https?:)?\/\/(i[0-2]\.hdslb\.com)(\/bfs\/[a-z0-9/_-]+\.(?:jpe?g|png|webp))$/i

function coverUrl(raw) {
  if (typeof raw !== 'string') return ''
  const match = coverPath.exec(raw)
  return match ? 'https://' + match[1].toLowerCase() + match[2] + '@320w_180h_1c.jpg' : ''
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
