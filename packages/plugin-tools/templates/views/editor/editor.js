import {view} from '@bilimusic/plugin-sdk/view'

const title = document.querySelector('#track')
const timeline = document.querySelector('#timeline')
const save = document.querySelector('#save')
const status = document.querySelector('#status')
let snapshot

function formatTime(milliseconds) {
  const seconds = Math.floor(milliseconds / 1_000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function show(next) {
  snapshot = next
  title.textContent = next.track.title
  timeline.value = next.entries.map(({startMs, title: name}) => `${formatTime(startMs)} ${name}`).join('\n')
  timeline.disabled = !next.editToken
  save.disabled = !next.editToken
  status.textContent = next.origin === 'official' ? '该视频的官方章节只读' : ''
}

async function load() {
  try {
    show(await view.request('load'))
  } catch (error) {
    status.textContent = error.message
  }
}

document.querySelector('#reload').addEventListener('click', () => {
  void load()
})

document.querySelector('#editor').addEventListener('submit', async event => {
  event.preventDefault()
  if (!snapshot?.editToken) return
  save.disabled = true
  timeline.disabled = true
  try {
    show(await view.request('save', {editToken: snapshot.editToken, timeline: timeline.value}))
    status.textContent = '章节已保存'
  } catch (error) {
    save.disabled = false
    timeline.disabled = false
    status.textContent = error.message
  }
})

void load()
