import type {LyricCandidate, LyricLine, LyricWord} from './lyrics'

const timestamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?]/g

const wordTimestamp = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g
const stampMs = (match: RegExpMatchArray) => Number(match[1]) * 60_000 + Number(match[2]) * 1000 + Number((match[3] || '').padEnd(3, '0').slice(0, 3))
export function parseLrc(source: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const rawLine of source.split(/\r?\n/)) {
    const body = rawLine.replace(timestamp, '').trim()
    const text = body.replace(wordTimestamp, '')
    const marks = [...body.matchAll(wordTimestamp)]
    const words: LyricWord[] = []
    for (let i = 0; i + 1 < marks.length; i++) {
      const word = body.slice(marks[i].index + marks[i][0].length, marks[i + 1].index)
      const startTimeMs = stampMs(marks[i]),
        endTimeMs = stampMs(marks[i + 1])
      if (word && endTimeMs > startTimeMs && endTimeMs - startTimeMs <= 60_000) words.push({text: word, startTimeMs, endTimeMs})
      else if (word && endTimeMs === startTimeMs && /^[\s\p{P}\p{S}]+$/u.test(word) && words.length) words[words.length - 1].text += word
    }
    for (const match of rawLine.matchAll(timestamp)) {
      const timeMs = stampMs(match)
      // Use word timing only if it covers the complete, unchanged sentence.
      const validWords = words.length > 0 && words.map(word => word.text).join('') === text && words.every((word, index) => word.startTimeMs >= timeMs && (!index || word.startTimeMs >= words[index - 1].endTimeMs))
      lines.push({timeMs, text, ...(validWords ? {words, endTimeMs: words[words.length - 1].endTimeMs} : {})})
    }
  }
  return lines.filter(line => line.text).sort((left, right) => left.timeMs - right.timeMs)
}

export const hasTimedLyrics = (source?: string) => Boolean(source && parseLrc(source).length)

export function candidateLines(candidate: LyricCandidate): LyricLine[] {
  const synced = candidate.syncedLyrics ? parseLrc(candidate.syncedLyrics) : []
  if (synced.length) return attachSupplementalLyrics(synced, candidate.translatedLyrics, candidate.romanizedLyrics)
  return (candidate.plainLyrics || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((text, index) => ({timeMs: index * 4_000, text}))
}

export function attachSupplementalLyrics(lines: LyricLine[], translated?: string, romanized?: string): LyricLine[] {
  const result = lines.map(line => ({...line}))
  for (const [field, source] of [
    ['translation', translated],
    ['romanization', romanized]
  ] as const) {
    if (!source) continue
    for (const auxiliary of parseLrc(source)) {
      // The services can round timestamps differently. Match time, never line number:
      // translation files often omit credits, instrumental passages or repeated lines.
      let low = 0,
        high = result.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (result[mid].timeMs < auxiliary.timeMs) low = mid + 1
        else high = mid
      }
      const indices = [low - 1, low].filter(index => index >= 0 && index < result.length)
      indices.sort((a, b) => Math.abs(result[a].timeMs - auxiliary.timeMs) - Math.abs(result[b].timeMs - auxiliary.timeMs))
      const index = indices.at(0)
      if (index === undefined || Math.abs(result[index].timeMs - auxiliary.timeMs) > 120) continue
      const text = auxiliary.text.trim()
      if (!text || text === '//' || text === result[index].text || text === result[index][field]) continue
      result[index][field] = result[index][field] ? `${result[index][field]} / ${text}` : text
    }
  }
  return result
}

export type LyricSupplement = 'off' | 'romanization' | 'translation'
export function lyricSupplementModes(lines: LyricLine[]): LyricSupplement[] {
  return ['off', ...(lines.some(line => line.romanization) ? ['romanization'] : []), ...(lines.some(line => line.translation) ? ['translation'] : [])] as LyricSupplement[]
}
export function nextLyricSupplement(mode: LyricSupplement, modes: LyricSupplement[]): LyricSupplement {
  return modes[(Math.max(0, modes.indexOf(mode)) + 1) % modes.length] || 'off'
}

export function bestCandidate(candidates: LyricCandidate[], durationSeconds: number): LyricCandidate | undefined {
  const available = candidates.filter(candidate => candidate.syncedLyrics || candidate.plainLyrics)
  const timed = available.filter(candidate => candidate.syncedLyrics)
  const ranked = (timed.length ? timed : available).map(candidate => ({candidate, delta: durationDelta(candidate, durationSeconds)}))
  if (!ranked.length) return undefined
  const closest = Math.min(...ranked.map(item => item.delta))
  // Anchor the comparison to the best match, not each adjacent pair: a fuzzy
  // sort comparator can otherwise change its answer when results arrive reordered.
  return ranked.filter(item => item.delta <= closest + 3).sort((left, right) => sourcePriority(left.candidate) - sourcePriority(right.candidate) || score(right.candidate, durationSeconds) - score(left.candidate, durationSeconds))[0].candidate
}

function sourcePriority(candidate: LyricCandidate) {
  return candidate.provider === 'qq' ? 0 : candidate.provider === 'netease' ? 1 : 2
}

function durationDelta(candidate: LyricCandidate, durationSeconds: number) {
  return durationSeconds > 0 && candidate.duration > 0 ? Math.abs(candidate.duration - durationSeconds) : 0
}

function score(candidate: LyricCandidate, durationSeconds: number) {
  return (candidate.syncedLyrics ? 100 : 0) + (candidate.plainLyrics ? 10 : 0) + (candidate.translatedLyrics ? 3 : 0) + (candidate.romanizedLyrics ? 3 : 0) - Math.min(durationDelta(candidate, durationSeconds), 60)
}
