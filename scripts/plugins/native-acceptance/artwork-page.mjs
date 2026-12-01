import {createArtworkObserver, view} from '@bilimusic/plugin-sdk/view'

const list = document.querySelector('main')
const status = document.querySelector('#status')
const button = document.querySelector('#ping')
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const start = performance.now()
const fast = () => list.querySelector('section:nth-child(2) img')
const slow = () => list.querySelector('section:first-child img')

async function until(predicate, message) {
  const deadline = performance.now() + 6000
  while (performance.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw Error(message)
}

function canLoad(url) {
  return new Promise(resolve => {
    const image = new Image()
    image.onload = () => resolve(true)
    image.onerror = () => resolve(false)
    image.src = url
  })
}

button.addEventListener('click', async () => {
  await view.request('ping')
  status.textContent = String(Number(status.textContent) + 1)
})

async function run() {
  const {initialState: input} = await view.getContext()
  if (input.foreign) {
    const deniedRef = await view.request('image', 'denied')
    return view.request('report', {
      foreign: await canLoad(input.foreign),
      denied: await view.resolveArtwork(deniedRef, {metadata: true})
    })
  }
  const covers = createArtworkObserver()
  const rows = input.long ? 300 : 15
  for (let index = 0; index < rows; index++) {
    const row = document.createElement('section')
    const cover = document.createElement('span')
    cover.className = 'cover'
    row.append(cover, document.createTextNode('封面测试 · ' + (index + 1)))
    list.append(row)
    const name = index === 0 || (index > 30 && index % 3 === 0) ? 'slow-' + (input.slowKey ?? 'long') : 'fast'
    let reference
    covers.observe(cover, async signal => (reference ??= await view.request('image', name, {signal})))
  }
  const firstTextMs = performance.now() - start
  await until(fast, '快图未显示')
  const fastMs = performance.now() - start
  if (slow()) throw Error('快图等待了首张慢图')
  if (!input.long) return view.request('report', {rows, fastMs})
  const retained = fast()
  const retainedUrl = retained.src
  window.scrollTo(0, 1400)
  await until(() => retained.getBoundingClientRect().bottom < -80, '封面没有滚出预加载范围')
  await frame()
  await frame()
  window.scrollTo(0, 0)
  await frame()
  await frame()
  if (fast() !== retained || retained.src !== retainedUrl || !retained.naturalWidth) throw Error('回滑时已加载封面被替换')
  const ref = await view.request('image', 'fast')
  const legacy = await view.resolveArtwork(ref)
  if (!(await canLoad(legacy))) throw Error('旧版资源地址无法加载')
  const metadata = await view.resolveArtwork(ref, {metadata: true})
  if (!(metadata?.width > 0 && metadata.height > 0)) throw Error('图片尺寸缺失')
  await view.releaseArtwork(metadata.url)
  if (await canLoad(metadata.url)) throw Error('已释放的资源仍可访问')
  const samples = []
  for (let index = 0; index < 25; index++) {
    window.scrollTo(0, (index * 770) % 23000)
    await frame()
    const before = performance.now()
    button.click()
    await until(() => Number(status.textContent) === index + 1, '插件交互未响应')
    await frame()
    samples.push(performance.now() - before)
  }
  const scrolled = performance.now()
  await until(
    () =>
      Array.from(list.querySelectorAll('img')).some(image => {
        const {top, bottom} = image.getBoundingClientRect()
        return image.naturalWidth > 0 && bottom > 0 && top < window.innerHeight
      }),
    '滚动到其他位置后未加载当前视口的封面'
  )
  return view.request('report', {rows, firstTextMs, fastMs, retainedOnReturn: true, restoredArtworkMs: performance.now() - scrolled, legacy, samples})
}

run().catch(error => view.request('report', {error: String(error.stack ?? error)}))
