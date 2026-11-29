import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomInt} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {dirname, resolve} from 'node:path'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'

const siteDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function startTestServer(port, env = {}) {
  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: siteDir,
    env: {...process.env, PORT: String(port), HOST: '127.0.0.1', PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, DATABASE_URL: '', ...env},
    stdio: ['ignore', 'pipe', 'pipe']
  })
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`)
      if (res.ok) return proc
    } catch {
      /* Server may not be listening yet; retry. */
    }
    await delay(100)
  }
  proc.kill()
  throw new Error('Test server failed to start')
}

test('static JPEG images return image/jpeg and support ETag 304 caching', async () => {
  const port = randomInt(33180, 33680)
  const proc = await startTestServer(port)
  try {
    const jpg = await fetch(`http://127.0.0.1:${port}/assets/qq-community.jpg`)
    assert.equal(jpg.status, 200)
    assert.equal(jpg.headers.get('content-type'), 'image/jpeg')
    const etag = jpg.headers.get('etag')
    assert.ok(etag, 'ETag should be set on static images')
    assert.match(jpg.headers.get('cache-control') || '', /max-age=86400/)

    const cached = await fetch(`http://127.0.0.1:${port}/assets/qq-community.jpg`, {
      headers: {'If-None-Match': etag}
    })
    assert.equal(cached.status, 304)

    const robots = await fetch(`http://127.0.0.1:${port}/robots.txt`)
    assert.equal(robots.status, 200)
    assert.match(robots.headers.get('content-type') || '', /^text\/plain/)

    const sitemap = await fetch(`http://127.0.0.1:${port}/sitemap.xml`)
    assert.equal(sitemap.status, 200)
    assert.match(sitemap.headers.get('content-type') || '', /^application\/xml/)
  } finally {
    proc.kill('SIGTERM')
  }
})

test('plugin pages and published files use their respective static routes and cache rules', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'bili-plugin-site-'))
  const port = randomInt(33680, 34180)
  const url = `http://127.0.0.1:${port}`
  const hash = 'a'.repeat(64)
  const packagePath = `packages/demo.sample/1.0.0/${hash}.json`
  const metadata = {
    'index.json': {schemaVersion: 1},
    'catalog.json': {payload: 'v1', signature: 'sample'},
    'index-v2.json': {schemaVersion: 2},
    'catalog-v2.json': {payload: 'v2', signature: 'sample'},
    'trust.json': {payload: 'trust', signature: 'sample'}
  }
  let proc
  try {
    await mkdir(resolve(directory, dirname(packagePath)), {recursive: true})
    await writeFile(resolve(directory, packagePath), JSON.stringify({id: 'demo.sample'}))
    await writeFile(resolve(directory, 'internal.txt'), 'This file is outside the public registry paths.')
    proc = await startTestServer(port, {PLUGIN_REGISTRY_PATH: directory})
    assert.equal((await fetch(`${url}/plugin-registry/trust.json`)).status, 404)
    assert.equal((await fetch(`${url}/plugin-registry/index-v2.json`)).status, 404)

    for (const path of ['/plugins', '/plugins/demo.sample?q=demo.sample', '/plugins/authors/demo']) {
      const page = await fetch(url + path)
      assert.equal(page.status, 200)
      assert.match(page.headers.get('content-type') || '', /^text\/html/)
      assert.match(await page.text(), /<title>插件市场 · BiliMusic<\/title>/)
    }
    for (const [name, content] of Object.entries(metadata)) {
      await writeFile(resolve(directory, name), JSON.stringify(content))
      const path = `${url}/plugin-registry/${name}`
      const catalog = await fetch(path)
      assert.equal(catalog.status, 200)
      assert.match(catalog.headers.get('content-type') || '', /^application\/json/)
      assert.equal(catalog.headers.get('cache-control'), 'no-cache')
      assert.deepEqual(await catalog.json(), content)
      const etag = catalog.headers.get('etag')
      assert.ok(etag, name)
      const revalidated = await fetch(path, {headers: {'If-None-Match': etag}})
      assert.equal(revalidated.status, 304)
      assert.equal(revalidated.headers.get('cache-control'), 'no-cache')
    }
    const plugin = await fetch(`${url}/plugin-registry/${packagePath}`)
    assert.equal(plugin.status, 200)
    assert.match(plugin.headers.get('cache-control') || '', /immutable/)
    assert.deepEqual(await plugin.json(), {id: 'demo.sample'})
    assert.equal((await fetch(`${url}/plugin-registry/internal.txt`)).status, 404)
    const stats = await fetch(`${url}/api/v1/plugin-download-stats`)
    assert.equal(stats.status, 200)
    assert.deepEqual(await stats.json(), {counts: {}, ratings: {}, available: false})
    assert.equal((await fetch(`${url}/api/v1/plugin-downloads`, {method: 'POST'})).status, 503)
    assert.equal((await fetch(`${url}/api/v1/plugin-ratings`, {method: 'POST', headers: {Origin: url}})).status, 403)
  } finally {
    proc?.kill('SIGTERM')
    await rm(directory, {recursive: true, force: true})
  }
})
