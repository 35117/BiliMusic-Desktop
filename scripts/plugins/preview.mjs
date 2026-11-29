import {readFile, stat} from 'node:fs/promises'
import {createServer} from 'node:http'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {packageLimit, validatePluginManifest} from './schema.mjs'

const bundledExample = new URL('../../plugins/packages/bilimusic.bili/1.0.0.json', import.meta.url)
const asset = (path, type) => ({path: new URL(path, import.meta.url), type})
const assets = new Map([
  ['/', asset('./preview/index.html', 'text/html; charset=utf-8')],
  ['/preview.js', asset('./preview/preview.js', 'text/javascript; charset=utf-8')],
  ['/preview.css', asset('./preview/preview.css', 'text/css; charset=utf-8')],
  ['/explore.css', asset('../../src/features/search/explore.css', 'text/css; charset=utf-8')],
  ['/app-icon.png', asset('../../public/app-icon.png', 'image/png')]
])

function reply(response, status, type, body) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff'
  })
  response.end(body)
}

export function createPluginPreviewServer(file = bundledExample) {
  const jsonType = 'application/json; charset=utf-8'
  const textType = 'text/plain; charset=utf-8'

  return createServer(async (request, response) => {
    if (request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
      reply(response, 403, textType, '请使用 127.0.0.1 打开预览。')
      return
    }
    if (request.method !== 'GET') {
      reply(response, 405, textType, '仅支持读取。')
      return
    }

    const path = request.url?.split('?')[0]
    if (path === '/manifest.json') {
      try {
        const info = await stat(file)
        if (!info.isFile() || info.size > packageLimit) {
          throw new Error('请选择不超过 64 KiB 的 JSON 声明文件。')
        }
        const manifest = JSON.parse(await readFile(file, 'utf8'))
        validatePluginManifest(manifest)
        reply(response, 200, jsonType, JSON.stringify(manifest))
      } catch (error) {
        const message = error instanceof Error && !('code' in error) ? error.message : '无法读取插件声明文件。'
        reply(response, 422, jsonType, JSON.stringify({error: message}))
      }
      return
    }

    const entry = assets.get(path)
    if (!entry) {
      reply(response, 404, textType, '未找到资源。')
      return
    }
    try {
      reply(response, 200, entry.type, await readFile(entry.path))
    } catch {
      reply(response, 500, textType, '无法读取预览资源。')
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {port: {type: 'string', default: '4175'}}})
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || positionals.length > 1) {
    throw new Error('用法: node scripts/plugins/preview.mjs [插件声明.json] [--port 4175]')
  }
  createPluginPreviewServer(positionals[0]).listen(port, '127.0.0.1', () => {
    console.log(`插件开发预览 http://127.0.0.1:${port}`)
  })
}
