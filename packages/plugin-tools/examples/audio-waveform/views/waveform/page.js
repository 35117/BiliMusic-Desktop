import {view} from '@bilimusic/plugin-sdk/view'

const canvas = document.querySelector('#waveform')
const status = document.querySelector('#status')
const controls = Array.from(document.querySelectorAll('[data-action]'))
const context = canvas.getContext('2d')

function draw({peaks, sampleRate, channels, durationMs}) {
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = getComputedStyle(canvas).color
  for (const [index, peak] of peaks.entries()) {
    const step = canvas.width / peaks.length
    const height = Math.max(1, peak * (canvas.height - 8))
    context.fillRect(index * step, (canvas.height - height) / 2, Math.max(1, step - 1.5), height)
  }
  status.textContent = `${durationMs} 毫秒 · ${sampleRate} Hz · ${channels} 声道`
}

for (const button of controls) {
  button.addEventListener('click', async () => {
    for (const control of controls) control.disabled = true
    status.textContent = '正在读取音频'
    try {
      draw(await view.request(button.dataset.action))
    } catch (error) {
      status.textContent = error.message
    } finally {
      for (const control of controls) control.disabled = false
    }
  })
}
