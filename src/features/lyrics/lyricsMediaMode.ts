export type LyricsMediaMode = 'cover' | 'video'

export function nextLyricsMediaPreference(preference: LyricsMediaMode, offline: boolean): LyricsMediaMode | undefined {
  if (preference === 'video') return 'cover'
  return offline ? undefined : 'video'
}

export function shouldLoadLyricsVideo(preference: LyricsMediaMode, offline: boolean, open: boolean, cid: number) {
  return preference === 'video' && !offline && open && cid > 0
}
