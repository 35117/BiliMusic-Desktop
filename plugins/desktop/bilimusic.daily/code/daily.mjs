export const recommendationDay = (now = Date.now()) => new Date(now + 7_200_000).toISOString().slice(0, 10)
export const recommendationDays = (day = recommendationDay()) => Array.from({length: 7}, (_, index) => new Date(Date.parse(day) - index * 86_400_000).toISOString().slice(0, 10))

function label(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 512) : undefined
}

export function coverThumbnailUrl(cover) {
  const text = String(cover ?? '')
  const marker = text.search(/[?#]/)
  const base = marker === -1 ? text : text.slice(0, marker)
  if (marker !== -1 && /\s/.test(text.slice(marker + 1))) return undefined
  let path = base
  if (/^https?:\/\//i.test(path)) path = path.slice(path.indexOf('//') + 2)
  else if (path.startsWith('//')) path = path.slice(2)
  else return undefined
  const host = /^p[1-4]\.music\.126\.net\//i.exec(path)
  if (!host) return undefined
  const tail = path.slice(host[0].length)
  const separator = tail.lastIndexOf('.')
  if (separator <= 0) return undefined
  const extension = tail.slice(separator + 1).toLowerCase()
  if (!/^[\w/=.-]+$/.test(tail.slice(0, separator)) || !['jpg', 'jpeg', 'png', 'webp'].includes(extension)) return undefined
  return `https://${path}?param=160y160`
}

export function parseSongs(response) {
  const values = response?.data?.dailySongs ?? response?.data?.recommend ?? response?.recommend ?? response?.dailySongs
  if (!Array.isArray(values)) throw new Error('推荐接口返回了无法读取的内容')
  const ids = new Set()
  return values.flatMap(song => {
    if (!song || typeof song !== 'object') return []
    const id = String(song.id ?? '')
    const title = label(song.name)
    if (!/^\d{1,20}$/.test(id) || !title || ids.has(id)) return []
    ids.add(id)
    const artists = song.ar ?? song.artists
    const album = song.al ?? song.album
    const duration = song.dt ?? song.duration
    return [Object.fromEntries(Object.entries({
      id, title, artists: Array.isArray(artists) ? artists.map(item => label(item?.name)).filter(Boolean) : [],
      album: label(album?.name), durationMs: Number.isSafeInteger(duration) && duration > 0 ? duration : undefined,
      cover: label(song.al?.picUrl) ?? label(song.album?.picUrl)
    }).filter(([, value]) => value !== undefined))]
  }).slice(0, 200)
}

export function mergeBindings(songs, binding) {
  return songs.map(song => {
    const choice = binding[song.id]
    return choice?.bvid ? {...song, ...choice} : song
  })
}

export function identity(song) {
  const {title, artists, album, durationMs} = song
  return {title, artists, ...(album ? {album} : {}), ...(durationMs ? {durationMs} : {})}
}
