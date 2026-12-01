import {view} from '@bilimusic/plugin-sdk/view'

const read = document.querySelector('#select')
const copy = document.querySelector('#copy')
const save = document.querySelector('#export')
const status = document.querySelector('#status')
const preview = document.querySelector('#preview')
let loaded = false

function handle(action, callback) {
  return async () => {
    read.disabled = copy.disabled = save.disabled = true
    try {
      callback(await view.request(action))
    } catch (error) {
      status.textContent = error.message
    } finally {
      read.disabled = false
      copy.disabled = save.disabled = !loaded
    }
  }
}

read.addEventListener('click', handle('select', result => {
  loaded = true
  status.textContent = result.name
  preview.textContent = result.preview
}))
copy.addEventListener('click', handle('copy', message => { status.textContent = message }))
save.addEventListener('click', handle('export', message => { status.textContent = message }))
