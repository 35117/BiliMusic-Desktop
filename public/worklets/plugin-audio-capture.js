/* global AudioWorkletProcessor, registerProcessor */
class PluginAudioCapture extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]
    const channel = input && input[0]
    if (channel && channel.length) {
      const samples = new Float32Array(channel)
      this.port.postMessage(samples, [samples.buffer])
    }
    return true
  }
}

registerProcessor('bilimusic-plugin-audio-capture', PluginAudioCapture)
