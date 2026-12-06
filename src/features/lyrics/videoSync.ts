type VideoClock = Pick<HTMLVideoElement, 'readyState' | 'seeking' | 'currentTime' | 'playbackRate' | 'paused' | 'pause' | 'play' | 'buffered'>

function hasBufferedTarget(buffered: TimeRanges, target: number, ahead = 0.15) {
  for (let index = 0; index < buffered.length; index += 1) {
    if (buffered.start(index) <= target && target + ahead <= buffered.end(index)) return true
  }
  return false
}

export function createBufferedFrameWatch() {
  let sample: {frames: number; since: number; audioTime: number} | undefined
  return {
    reset() {
      sample = undefined
    },
    stalled(buffered: TimeRanges, position: number, frames: number | undefined, audioTime: number, now: number) {
      // A stationary decoded-frame count is meaningful only when there is
      // media to decode at the requested position and audio keeps advancing.
      if (!frames || !hasBufferedTarget(buffered, position, 1)) {
        sample = undefined
        return false
      }
      if (!sample || frames !== sample.frames || audioTime < sample.audioTime) {
        sample = {frames, since: now, audioTime}
      }
      return now - sample.since >= 2200 && audioTime - sample.audioTime >= 0.5
    }
  }
}

type StartupAlignment = {waitForDecodedFrame: boolean; metadataSeekIssued?: boolean}
type SeekCooldown = {now: number; lastUnbufferedSeek?: number}
const UNBUFFERED_SEEK_COOLDOWN_MS = 4500

// Returns whether an explicit alignment still needs to be applied.
export function synchronizeVideo(video: VideoClock, audioTime: number, playing: boolean, previousTime: number, force = false, elapsedSeconds = 0, rate = 1, startup?: StartupAlignment, cooldown?: SeekCooldown) {
  if (!playing && !video.paused) video.pause()
  const change = audioTime - previousTime
  const jumped = change < -1 || change > elapsedSeconds * rate + 1
  const align = force || jumped
  const ready = video.readyState >= 2
  if (video.readyState < 1 || video.seeking || (!ready && (startup?.waitForDecodedFrame || startup?.metadataSeekIssued))) return align

  const target = Math.max(0, audioTime)
  const drift = target - video.currentTime
  // A short lead while audio starts does not need a second range request.
  const nearBeginning = startup && playing && !jumped && target <= 1 && video.currentTime < 0.2
  const distance = Math.abs(drift)
  const buffered = ready && distance > 2 && hasBufferedTarget(video.buffered, target)
  const forcedCorrection = ready && playing && distance > 3 && !buffered && cooldown && cooldown.now - (cooldown.lastUnbufferedSeek ?? -Infinity) >= UNBUFFERED_SEEK_COOLDOWN_MS
  // A metadata seek starts the range request. Leave alignment pending until
  // there is a decoded frame, then check it against the current audio clock.
  if (!nearBeginning && distance > 0.2 && (align || (ready && !playing) || buffered || forcedCorrection)) {
    video.currentTime = target
    video.playbackRate = rate
    if (startup && !ready) startup.metadataSeekIssued = true
    if (cooldown && ready && playing && distance > 3 && !buffered) cooldown.lastUnbufferedSeek = cooldown.now
    return Boolean(startup && !ready && align)
  }

  if (ready) {
    video.playbackRate = rate * (Math.abs(drift) < 0.12 ? 1 : drift > 2 ? 1.18 : drift > 0 ? 1.06 : 0.94)
    if (playing && video.paused) void video.play().catch(() => undefined)
  }
  return Boolean(startup && !ready && align)
}
