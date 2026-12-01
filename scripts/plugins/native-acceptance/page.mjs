import {view} from '@bilimusic/plugin-sdk/view'

async function inspect() {
  document.querySelector('main').textContent = '原生插件页面已加载'
  const {initialState} = await view.getContext()
  let button
  if (initialState.clickProbe) {
    button = document.createElement('button')
    button.textContent = '测试插件触控'
    Object.assign(button.style, {display: 'block', width: '80%', height: '120px', margin: '32px auto'})
    document.body.append(button)
  }
  const target = initialState.target
  const bridgeIsolated = typeof window.__TAURI_INTERNALS__ === 'undefined' && typeof window.__TAURI__ === 'undefined'
  const popupApiExposed = typeof window.open === 'function'
  window.open?.(target, '_blank')?.close()
  const link = document.createElement('a')
  link.href = target
  link.target = '_blank'
  document.body.append(link)
  link.click()
  location.assign(target)
  let capture = 'unavailable'
  if (navigator.mediaDevices?.getUserMedia) {
    capture = await Promise.race([
      navigator.mediaDevices.getUserMedia({audio: true}).then(
        stream => {
          stream.getTracks().forEach(track => track.stop())
          return 'granted'
        },
        () => 'denied'
      ),
      new Promise(resolve => setTimeout(() => resolve('timed out'), 1500))
    ])
  }
  await new Promise(resolve => setTimeout(resolve, 80))
  const result = {bridgeIsolated, popupApiExposed, capture, stayedOnPage: location.pathname.endsWith('/index.html'), userAgent: navigator.userAgent}
  const report = () => view.request('report', {...result, viewportHeight: innerHeight})
  if (button) {
    const bounds = button.getBoundingClientRect()
    result.clickTarget = {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2}
    button.addEventListener(
      'click',
      event => {
        result.trustedClick = event.isTrusted
        void report()
      },
      {once: true}
    )
    window.addEventListener('resize', () => void report())
  }
  await report()
}

inspect().catch(error => view.request('report', {error: String(error.message ?? error)}))
