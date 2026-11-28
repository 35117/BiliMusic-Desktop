/** Presentation only: retain the source text and timed-word indices. */
export function lyricDisplayText(text: string) {
  return text.replace(/[♪♫♬♩🎵🎶]/gu, '')
}
