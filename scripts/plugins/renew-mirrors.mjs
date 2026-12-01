import {execFile, spawn} from 'node:child_process'
import {chmod, cp, lstat, mkdtemp, readFile, readlink, realpath, rename, rm, symlink} from 'node:fs/promises'
import {homedir, tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual, parseArgs, promisify} from 'node:util'
import {renewDesktopV4, verifyDesktopV4Snapshot} from './catalog.mjs'
import {desktopSnapshotLifetime} from './schema.mjs'

const run = promisify(execFile)
const metadata = ['trust-desktop.json', 'catalog-v4.json', 'index-v4.json']
const registry = 'plugin-registry'
const giteeMirror = 'https://gitee.com/yoaker/BiliMusic-Plugins.git'
// Git consumes the helper output directly. Credentials never enter a remote URL or command argument.
const giteeCredential = 'credential.https://gitee.com.helper=!f() { [ "$1" = get ] || return 0; printf "username=yoaker\\npassword="; gitee auth token --hostname gitee.com; }; f'

function sameSnapshot(actual, expected) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error('Mirror does not serve the expected catalog snapshot')
}

function isNextRenewal(previous, next, revoke) {
  const {revision, issuedAt, expiresAt, revoked, ...content} = next
  const {revision: oldRevision, issuedAt: oldIssue, expiresAt: oldExpiry, revoked: oldRevoked, ...oldContent} = previous
  const expected = revoke ? [...oldRevoked, revoke] : oldRevoked
  return revision === oldRevision + 1 && issuedAt >= oldIssue && expiresAt >= oldExpiry && isDeepStrictEqual(content, oldContent) && isDeepStrictEqual(revoked, expected)
}

function invokeWebsite(host, code, root, action, payload) {
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  const remote = ['python3', '-c', code, root, action].map(quote).join(' ')
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '--', host, remote])
    let output = ''
    let errors = ''
    child.stdout.setEncoding('utf8').on('data', data => {
      output += data
    })
    child.stderr.setEncoding('utf8').on('data', data => {
      errors += data
    })
    child.stdin.on('error', reject)
    child.on('error', reject)
    child.on('close', status => {
      if (status !== 0) return reject(new Error(`Website ${action} failed: ${errors.trim()}`))
      try {
        resolve(JSON.parse(output))
      } catch (error) {
        reject(error)
      }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

async function remoteWebsite(host, root) {
  const code = await readFile(new URL('./renew-website.py', import.meta.url), 'utf8')
  const runWebsite = (action, payload) => invokeWebsite(host, code, root, action, payload)
  return {
    async stage(candidate, previous, next) {
      const files = Object.fromEntries(await Promise.all(metadata.map(async file => [file, (await readFile(join(candidate, file))).toString('base64')])))
      const digests = {previousDigest: previous.indexDigest, nextDigest: next.indexDigest}
      const staged = await runWebsite('stage', {...digests, files})
      return {
        activate: () => runWebsite('activate', {...staged, ...digests}),
        rollback: () => runWebsite('rollback', staged),
        cleanup: activated => (activated ? undefined : runWebsite('discard', staged))
      }
    }
  }
}

async function localWebsite(websiteRoot, verify) {
  const root = await realpath(websiteRoot)
  const current = join(root, 'current')
  const pointer = await readlink(current)
  const directory = await realpath(current)
  if (dirname(directory) !== root) throw new Error('The website current symlink must point to a version directory inside the website root')
  return {
    directory,
    async stage(candidate, previous, expected) {
      const {epoch, revision} = expected.catalog
      const stage = await mkdtemp(join(root, `v4-${epoch}-${revision}-`))
      const pending = join(stage, '.next-current')
      const rollback = join(stage, '.rollback-current')
      const target = basename(stage)
      try {
        await cp(directory, stage, {recursive: true, verbatimSymlinks: true})
        await chmod(stage, (await lstat(directory)).mode & 0o777)
        for (const file of metadata) await cp(join(candidate, file), join(stage, file))
        sameSnapshot(await verify({directory: stage}), expected)
        await symlink(target, pending)
        await symlink(pointer, rollback)
      } catch (error) {
        await rm(stage, {recursive: true, force: true})
        throw error
      }
      return {
        async activate() {
          if ((await readlink(current)) !== pointer) throw new Error('Website changed during renewal')
          await rename(pending, current)
        },
        async rollback() {
          if ((await readlink(current)) === target) await rename(rollback, current)
        },
        async cleanup(activated) {
          if (activated || (await readlink(current)) === target) await rm(rollback, {force: true})
          else await rm(stage, {recursive: true, force: true})
        }
      }
    }
  }
}

export async function renewMirrors({websiteRoot, websiteUrl, websiteSsh, mirrorGit, mirrorUrl, privateKey, recoveryPublicKey, extendLifetime = false, useGiteeCli = false, allowLoopback = false, retries = 6, retryMs = 5000, revoke, metadataSource, revision}) {
  if (![websiteRoot, websiteUrl, mirrorGit, mirrorUrl, privateKey, recoveryPublicKey].every(Boolean)) {
    throw new Error('Renewal requires the website root, both URLs, the mirror Git remote and signing key paths')
  }
  if (new URL(websiteUrl).href === new URL(mirrorUrl).href) throw new Error('Configure two independent mirror URLs')
  const verify = options => verifyDesktopV4Snapshot({recoveryPublicKey, allowLoopback, ...options})
  const website = websiteSsh ? await remoteWebsite(websiteSsh, websiteRoot) : await localWebsite(websiteRoot, verify)
  const temp = await mkdtemp(join(tmpdir(), 'bilimusic-renew-'))
  const checkout = join(temp, 'mirror')
  const mirror = join(checkout, registry)
  const gitOptions = useGiteeCli && mirrorGit === giteeMirror ? ['-c', giteeCredential] : []
  const gitEnv = {...process.env, GIT_TERMINAL_PROMPT: '0'}
  const git = (...args) => run('git', [...gitOptions, ...args], {cwd: checkout, env: gitEnv})
  async function verifyLive(url, expected, allowExpired = false) {
    for (let attempt = 1; ; attempt++) {
      try {
        sameSnapshot(await verify({url, allowExpired}), expected)
        return
      } catch (error) {
        if (attempt >= retries) throw new Error(`Mirror verification failed for ${url}`, {cause: error})
        await delay(retryMs)
      }
    }
  }
  let websiteStage
  let activated = false
  try {
    await run('git', ['clone', '--single-branch', '--branch', 'main', '--', mirrorGit, checkout], {env: gitEnv})
    for (const directory of [website.directory, mirror].filter(Boolean)) {
      if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a regular release directory')
      for (const file of metadata) {
        if (!(await lstat(join(directory, file))).isFile()) throw new Error(`Expected a regular file: ${file}`)
      }
    }
    const [fromWebsite, fromMirror] = await Promise.all([verify(website.directory ? {directory: website.directory, allowExpired: true} : {url: websiteUrl, allowExpired: true}), verify({directory: mirror, allowExpired: true})])
    await Promise.all([verifyLive(websiteUrl, fromWebsite, true), verifyLive(mirrorUrl, fromMirror, true)])
    let candidate = mirror
    let expected = fromMirror
    const aligned = isDeepStrictEqual(fromWebsite, fromMirror)
    if (aligned) {
      candidate = join(temp, 'candidate')
      const renewed = await renewDesktopV4({previous: mirror, output: candidate, privateKey, recoveryPublicKey, extendLifetime, revoke, metadataSource})
      if (!renewed) return {status: 'current', revision: fromWebsite.catalog.revision, epoch: fromWebsite.catalog.epoch}
      expected = await verify({directory: candidate})
    }
    const next = expected.catalog
    if (revision !== undefined && next.revision !== revision) throw new Error(`Expected revision ${revision}, got ${next.revision}`)
    if (next.expiresAt - next.issuedAt !== desktopSnapshotLifetime) throw new Error('Pending renewal must have a 90-day lifetime')
    if (expected.trustDigest !== fromWebsite.trustDigest || !isNextRenewal(fromWebsite.catalog, next, revoke)) {
      throw new Error('Mirrors diverged beyond a single signed renewal. Reconcile the published snapshots first.')
    }

    websiteStage = await website.stage(candidate, fromWebsite, expected)
    if (aligned) {
      for (const file of metadata) await cp(join(candidate, file), join(mirror, file))
      sameSnapshot(await verify({directory: mirror}), expected)
      await git('add', '--', ...metadata.map(file => join(registry, file)))
      await git('-c', 'user.name=BiliMusic Plugin Catalog', '-c', 'user.email=plugin-catalog@bilimusic.cn', 'commit', '-m', `${revoke ? 'Revoke ' + revoke.id + ' ' + revoke.version + ' in' : 'Renew'} plugin catalog v4 epoch ${next.epoch} revision ${next.revision}`)
      await git('push', 'origin', 'HEAD:refs/heads/main')
    }
    await verifyLive(mirrorUrl, expected)

    await websiteStage.activate()
    activated = true
    try {
      await verifyLive(websiteUrl, expected)
    } catch (error) {
      await websiteStage.rollback()
      throw error
    }
    return {status: aligned ? 'renewed' : 'resumed', revision: next.revision, epoch: next.epoch}
  } finally {
    await rm(temp, {recursive: true, force: true})
    if (websiteStage) await websiteStage.cleanup(activated)
  }
}

export async function resolveWebsiteDeployment({env = process.env, local = false, configPath = join(homedir(), '.config', 'BiliMusic', 'plugin-signing', 'deploy.json')} = {}) {
  const root = env.PLUGIN_WEBSITE_ROOT?.trim()
  const ssh = env.PLUGIN_WEBSITE_SSH?.trim()
  let config = {}
  if (!root || (local && !ssh)) {
    try {
      const metadata = await lstat(configPath)
      if (!metadata.isFile() || (metadata.mode & 0o077) !== 0) throw new Error('Insecure deployment file')
      config = JSON.parse(await readFile(configPath, 'utf8'))
      if (!config || Array.isArray(config) || typeof config !== 'object' || [config.websiteRoot, config.websiteSsh].some(value => value !== undefined && typeof value !== 'string')) {
        throw new Error('Invalid deployment file')
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Cannot read deployment settings. Check deploy.json format and set its permissions to 0600.')
    }
  }
  const websiteRoot = root || config.websiteRoot?.trim()
  const websiteSsh = ssh || config.websiteSsh?.trim()
  if (!websiteRoot || (local && !websiteSsh)) {
    throw new Error('Set PLUGIN_WEBSITE_ROOT and, for local signing, PLUGIN_WEBSITE_SSH, or configure ~/.config/BiliMusic/plugin-signing/deploy.json.')
  }
  return {websiteRoot, websiteSsh}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const {values} = parseArgs({
    options: {
      'local-signing': {type: 'boolean'},
      'extend-lifetime': {type: 'boolean'},
      revoke: {type: 'boolean'},
      id: {type: 'string'},
      version: {type: 'string'},
      'metadata-source': {type: 'string'},
      revision: {type: 'string'}
    }
  })
  const local = values['local-signing']
  if (values.revoke ? !values.id || !values.version : values.id || values.version) throw new Error('Use --revoke --id <id> --version <version>')
  if (values.revoke && values['metadata-source']) throw new Error('Use a separate publication for ownership changes')
  const keys = join(homedir(), '.config', 'BiliMusic', 'plugin-signing', 'v4')
  const env = process.env
  resolveWebsiteDeployment({env, local})
    .then(deployment =>
      renewMirrors({
        ...deployment,
        websiteUrl: env.PLUGIN_WEBSITE_URL || (local ? 'https://bilimusic.cn/plugin-registry/' : undefined),
        mirrorGit: env.PLUGIN_MIRROR_GIT || (local ? giteeMirror : undefined),
        mirrorUrl: env.PLUGIN_MIRROR_URL || (local ? 'https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/' : undefined),
        privateKey: env.PLUGIN_V4_SIGNING_KEY_PATH || (local ? join(keys, 'signing', 'private.pem') : undefined),
        recoveryPublicKey: env.PLUGIN_V4_ROOT_KEY_PATH || (local ? join(keys, 'recovery', 'public.pem') : undefined),
        extendLifetime: local && values['extend-lifetime'],
        revoke: values.revoke ? {id: values.id, version: values.version} : undefined,
        metadataSource: values['metadata-source'],
        revision: values.revision === undefined ? undefined : Number(values.revision),
        useGiteeCli: local
      })
    )
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error(error.message)
      if (error.cause) console.error(error.cause.message)
      process.exitCode = 1
    })
}
