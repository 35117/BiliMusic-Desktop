function matchChapterLine(line) {
  const separator = line.search(/\s/)
  if (separator === -1) return null
  const title = line.slice(separator + 1)
  if (!title) return null
  const parts = line.slice(0, separator).split(':')
  if (parts.length === 2) {
    const [minutes, seconds] = parts
    if (!/^\d{1,3}$/.test(minutes) || !/^[0-5]\d$/.test(seconds)) return null
    return [undefined, undefined, minutes, seconds, title]
  }
  if (parts.length === 3) {
    const [hours, minutes, seconds] = parts
    if (!/^\d{1,3}$/.test(hours) || !/^\d{1,3}$/.test(minutes) || !/^[0-5]\d$/.test(seconds)) return null
    return [undefined, hours, minutes, seconds, title]
  }
  return null
}

export function readEditedChapters(timeline) {
  const lines = timeline.trim().split(/\r?\n/).filter(line => line.trim())
  if (lines.length > 200) throw new Error('最多可保存 200 章')
  if (!lines.length) return null
  let previous = -1
  return lines.map((line, index) => {
    const match = matchChapterLine(line.trim())
    if (!match || (match[1] && Number(match[2]) > 59)) throw new Error(`第 ${index + 1} 行需要使用「分:秒 标题」`)
    const startMs = (Number(match[1] ?? 0) * 3_600 + Number(match[2]) * 60 + Number(match[3])) * 1_000
    if (startMs <= previous) throw new Error(`第 ${index + 1} 行的时间需要晚于上一行`)
    const title = match[4].trimStart()
    if ([...title].length > 160) throw new Error(`第 ${index + 1} 行的标题过长`)
    previous = startMs
    return {startMs, title}
  })
}
