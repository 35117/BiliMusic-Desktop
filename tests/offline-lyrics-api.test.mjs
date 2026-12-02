import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {test} from 'node:test'
import {build} from 'esbuild'

const compiled = await build({
  stdin: {
    contents: "export {getStoredLyrics} from './src/services/desktopApi'; export {getSubtitles, getSubtitleLines} from './src/services/mediaSources'",
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  plugins: [
    {
      name: 'offline-lyrics-ipc',
      setup(builder) {
        builder.onResolve({filter: /^@tauri-apps\/api\/core$/}, () => ({path: 'core', namespace: 'offline'}))
        builder.onLoad({filter: /^core$/, namespace: 'offline'}, () => ({
          contents: 'export const isTauri=()=>true; export const invoke=(...args)=>fixture.invoke(...args); export class Channel {}'
        }))
      }
    }
  ]
})
const module = {exports: {}}
const calls = []
let stored
const choice = {language: 'ai-zh', languageKey: 'zh', ai: true, label: 'AI 中文'}
const line = {timeMs: 0, endTimeMs: 1000, text: '离线字幕'}
new Function('require', 'module', 'exports', 'fixture', compiled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports, {
  invoke(command, args) {
    calls.push([command, args])
    switch (command) {
      case 'lyrics_get':
        return stored
      case 'bili_subtitles':
        return [choice]
      case 'bili_subtitle_lines':
        return [line]
      default:
        throw new Error('unexpected online lookup')
    }
  }
})
const {getStoredLyrics, getSubtitles, getSubtitleLines} = module.exports
const bvid = 'BV1test12345'
const cid = 42
const trackId = `bilibili:${bvid}:${cid}`

test('offline lyrics query SQLite even with an uncached sync selection, without rehydrating over the network', async () => {
  for (const rawText of ['[00:00]离线歌词', '']) {
    stored = {trackId, rawText, provider: 'lrclib', providerLyricId: '7'}
    assert.equal(await getStoredLyrics(trackId, true), stored)
  }
  assert.deepEqual(calls.splice(0), [
    ['lyrics_get', {trackId}],
    ['lyrics_get', {trackId}]
  ])
})

test('offline subtitle list and selected cue reads pass the local-only flag to IPC', async () => {
  assert.deepEqual(await getSubtitles(bvid, cid, true), [choice])
  assert.deepEqual(await getSubtitleLines(bvid, cid, choice.language, true), [line])
  assert.deepEqual(calls.splice(0), [
    ['bili_subtitles', {bvid, cid, offlineOnly: true}],
    ['bili_subtitle_lines', {bvid, cid, language: choice.language, offlineOnly: true}]
  ])
})
