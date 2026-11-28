export type CommentEmote = { text: string; url?: string }
export type CommentEmotePackage = { id: string; name: string; emotes: CommentEmote[] }
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object'
const lockedFrom = (value: unknown) => {
  if (!isRecord(value)) return false
  return value.unlocked === 0 || value.unlocked === false
}
export function parseEmotePackages(data: unknown): CommentEmotePackage[] {
  if (!isRecord(data) || !Array.isArray(data.packages)) return []
  return data.packages.slice(0, 100).flatMap((pack: unknown, index) => {
    if (!isRecord(pack) || !Array.isArray(pack.emote)) return []
    const standard = pack.id === 1 || pack.id === 2
    if (!standard && lockedFrom(pack.flags)) return []
    const emotes = pack.emote.slice(0, 400).flatMap((item: unknown) => {
      if (!isRecord(item)) return []
      if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > 80 || (!standard && lockedFrom(item.flags))) return []
      const url = typeof item.url === 'string' ? item.url.replace(/^http:\/\//, 'https://').replace(/^\/\//, 'https://') : ''
      return [{ text: item.text, url: url.startsWith('https://') ? url : undefined }]
    })
    const id = typeof pack.id === 'string' || typeof pack.id === 'number' ? String(pack.id) : String(index)
    return emotes.length ? [{ id, name: typeof pack.text === 'string' ? pack.text : '表情', emotes }] : []
  })
}
export function insertCommentEmote(message: string, token: string, start: number, end: number, limit = 1000) {
  const next = message.slice(0, start) + token + message.slice(end)
  return Array.from(next).length <= limit ? { message: next, cursor: start + token.length } : undefined
}
