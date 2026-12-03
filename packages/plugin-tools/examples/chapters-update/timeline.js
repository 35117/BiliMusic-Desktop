function matchChapterLine(line) {
  const separator = line.search(/[\s|]/)
  if (separator === -1) return null
  const rest = line.slice(separator)
  if (rest.length < 2) return null
  const clock = line.slice(0, separator)
  const dot = clock.indexOf('.')
  let milliseconds
  if (dot !== -1) {
    milliseconds = clock.slice(dot + 1)
    if (!/^\d{1,3}$/.test(milliseconds)) return null
  }
  const parts = (dot === -1 ? clock : clock.slice(0, dot)).split(':')
  let hours
  let minutes
  let seconds
  if (parts.length === 2) {
    ;[minutes, seconds] = parts
  } else if (parts.length === 3) {
    ;[hours, minutes, seconds] = parts
    if (!/^\d{1,3}$/.test(hours)) return null
  } else {
    return null
  }
  if (!/^\d{1,3}$/.test(minutes) || !/^[0-5]\d$/.test(seconds)) return null
  return [undefined, hours, minutes, seconds, milliseconds, rest]
}

export function readEditedChapters(timeline) {
  const lines = timeline.trim().split(/\r?\n/).filter(line => line.trim())
  if (lines.length > 200) throw new Error('最多可保存 200 章')
  if (!lines.length) return null
  let previous = -1
  return lines.map((line, index) => {
    const match = matchChapterLine(line.trim())
    if (!match || (match[1] && Number(match[2]) > 59)) throw new Error(`第 ${index + 1} 行需要时间和标题`)
    const startMs = (Number(match[1] ?? 0) * 3_600 + Number(match[2]) * 60 + Number(match[3])) * 1_000 + Number((match[4] ?? '').padEnd(3, '0'))
    if (startMs <= previous) throw new Error(`第 ${index + 1} 行的时间需要晚于上一行`)
    const title = match[5].trimStart().replace(/^\|/, '').trimStart()
    if (!title) throw new Error(`第 ${index + 1} 行需要时间和标题`)
    if ([...title].length > 160) throw new Error(`第 ${index + 1} 行的标题过长`)
    previous = startMs
    return {startMs, title}
  })
}
