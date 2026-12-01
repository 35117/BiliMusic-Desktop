import {PluginError} from '@bilimusic/plugin-sdk'

const durationMs = 1800
const bins = 96

export function peakEnvelope(bytes, channels) {
  const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = channels * 2
  const frames = Math.floor(samples.byteLength / width)
  if (!Number.isFinite(frames) || !frames) return []
  const peaks = Array(Math.min(frames, bins)).fill(0)
  for (let frame = 0; frame < frames; frame++) {
    const bin = Math.floor(frame * peaks.length / frames)
    for (let channel = 0; channel < channels; channel++) {
      peaks[bin] = Math.max(peaks[bin], Math.abs(samples.getInt16(frame * width + channel * 2, true)) / 32_768)
    }
  }
  return peaks
}

export function activate(sdk) {
  sdk.commands.bind('open', () => sdk.views.open('waveform'))

  const summarize = ({bytes, channels, sampleRate, durationMs: sampleDuration}) => ({
    peaks: peakEnvelope(bytes, channels), channels, sampleRate, durationMs: sampleDuration
  })

  async function permission(name) {
    if (await sdk.host.requestPermission(name) === 'denied') throw new PluginError('permission_denied', '未授权读取音频')
  }

  sdk.views.handle('waveform', {
    async microphone() {
      await permission('audio.capture')
      return summarize(await sdk.audio.sample({source: 'microphone', durationMs}))
    },
    async current() {
      await permission('audio.current')
      return summarize(await sdk.audio.sample({source: 'current', durationMs}))
    },
    async file() {
      await permission('files.read')
      await permission('audio.decode')
      const [selected] = await sdk.files.pick({mode: 'open', types: ['audio/*']})
      if (!selected) throw new PluginError('user_cancelled', '未选择音频文件')
      try {
        return summarize(await sdk.audio.sample({source: 'file', file: selected.file, durationMs}))
      } finally {
        await sdk.files.release(selected.file)
      }
    }
  })
}
