export function readEditedChapters(timeline) {
  const lines = timeline.trim().split(/\r?\n/).filter(line => line.trim())
  if (lines.length > 200) throw new Error('最多可保存 200 章')
  if (!lines.length) return null
  let previous = -1
  return lines.map((line, index) => {
    const match = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?([\s|].+)$/.exec(line.trim())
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
