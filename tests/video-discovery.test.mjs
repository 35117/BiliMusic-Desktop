import assert from 'node:assert/strict'
import test from 'node:test'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
const {QueryClient, QueryClientProvider} = createRequire(import.meta.url)('@tanstack/react-query')

const {outputFiles} = await build({
  stdin: {
    contents: "export * from './src/features/video/VideoDescription'; export * from './src/features/collections/CreatorVideoSort'; export {getCreatorCatalog} from './src/services/desktopApi'",
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  format: 'cjs',
  platform: 'node',
  loader: {'.css': 'empty'},
  external: ['react', 'react/jsx-runtime', '@tanstack/react-query'],
  plugins: [
    {
      name: 'capture-tauri-commands',
      setup(builder) {
        builder.onResolve({filter: /^@tauri-apps\/api\/core$/}, () => ({path: 'tauri', namespace: 'test'}))
        builder.onLoad({filter: /.*/, namespace: 'test'}, () => ({contents: 'export const invoke = (...args) => globalThis.videoDiscoveryFixture(...args); export const isTauri=()=>true; export class Channel {}'}))
      }
    }
  ]
})
const module = {exports: {}}
new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
const {CommentVideoDescription, VideoDescriptionBody, videoDescriptionBvid, videoDescriptionQuery, CreatorVideoSort, resetCreatorVideoPages, getCreatorCatalog} = module.exports
const bvid = 'BV1EAHyeKEkG'

test('creator sort buttons expose the selected order and catalog requests only send it for videos', async () => {
  const observed = []
  globalThis.videoDiscoveryFixture = async (command, args) => observed.push([command, args])
  const html = renderToStaticMarkup(createElement(CreatorVideoSort, {order: 'click', onChange() {}}))
  assert.match(html, /aria-pressed="false">最新/)
  assert.match(html, /aria-pressed="true">最多播放/)
  await getCreatorCatalog('videos', 42, 1, '钢琴')
  await getCreatorCatalog('videos', 42, 1, '钢琴', 'click')
  await getCreatorCatalog('seasons', 42, 1, '', 'click')
  assert.deepEqual(observed, [
    ['bili_creator_catalog_v2', {request: {action: 'videos', mid: 42, page: 1, keyword: '钢琴', order: 'pubdate'}}],
    ['bili_creator_catalog_v2', {request: {action: 'videos', mid: 42, page: 1, keyword: '钢琴', order: 'click'}}],
    ['bili_creator_catalog_v2', {request: {action: 'seasons', mid: 42, page: 1, keyword: '', order: undefined}}]
  ])
})

test('switching back to a creator sort uses page one for that keyword and leaves other cache entries intact', () => {
  const client = new QueryClient()
  const latest = ['creator-catalog', 42, 'videos', '钢琴', 'pubdate']
  const hot = ['creator-catalog', 42, 'videos', '钢琴', 'click']
  const otherKeyword = ['creator-catalog', 42, 'videos', '爵士', 'click']
  client.setQueryData(latest, {pages: ['latest1', 'latest2'], pageParams: [1, 2]})
  client.setQueryData(hot, {pages: ['hot1', 'hot2'], pageParams: [1, 2]})
  client.setQueryData(otherKeyword, {pages: ['jazz1', 'jazz2'], pageParams: [1, 2]})
  resetCreatorVideoPages(client, hot)
  assert.deepEqual(client.getQueryData(hot), {pages: ['hot1'], pageParams: [1]})
  assert.equal(client.getQueryData(latest).pages.length, 2)
  assert.equal(client.getQueryData(otherKeyword).pages.length, 2)
})

test('comments and the description dialog share one request and render selectable text and metadata', async () => {
  const client = new QueryClient()
  const detail = {bvid, title: '视频标题', uploaderName: 'UP 主', publishedAt: 1700000000, description: '制作笔记\n第二行 <script>示例</script>'}
  let calls = 0
  globalThis.videoDiscoveryFixture = async (command, args) => {
    assert.equal(command, 'bili_video_description')
    assert.deepEqual(args, {bvid})
    calls++
    return detail
  }
  assert.equal(videoDescriptionBvid({provider: 'bilibili', bvid: 'bv' + bvid.slice(2)}), bvid)
  assert.equal(videoDescriptionBvid({provider: 'bilibili', bvid: 'local-song'}), undefined)
  const [preview, dialog] = await Promise.all([client.fetchQuery(videoDescriptionQuery(bvid)), client.fetchQuery(videoDescriptionQuery(bvid))])
  assert.equal(await client.fetchQuery(videoDescriptionQuery(bvid)), preview)
  assert.equal(preview, dialog)
  assert.equal(calls, 1)
  const render = (component, props) => renderToStaticMarkup(createElement(QueryClientProvider, {client}, createElement(component, props)))
  assert.match(render(CommentVideoDescription, {bvid}), /data-collapsed="true" data-native-text-selection="true">制作笔记\n第二行 &lt;script&gt;/)
  const body = render(VideoDescriptionBody, {bvid, title: '备用标题'})
  assert.match(body, /视频标题.*UP 主.*BV1EAHyeKEkG/s)
  assert.match(body, /data-native-text-selection="true">制作笔记\n第二行 &lt;script&gt;/)
  client.setQueryData(videoDescriptionQuery(bvid).queryKey, {...detail, description: null})
  assert.equal(render(CommentVideoDescription, {bvid}), '')
  assert.match(render(VideoDescriptionBody, {bvid, title: '备用标题'}), /这条视频没有简介/)
})
