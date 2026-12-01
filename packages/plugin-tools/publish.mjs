import {execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual, promisify} from 'node:util'
import {readPluginArchive} from './archive.mjs'
import {buildProject, testProject, validateProject} from './project.mjs'
import {downloadReleaseAsset, validateReleaseUrl} from './release-asset.mjs'

const packedCatalog = new URL('./.packed/catalog.mjs', import.meta.url)
const schema = await import(existsSync(packedCatalog) ? packedCatalog : '../../scripts/plugins/catalog.mjs')
const {compareVersions, validateAuthor, validatePluginEntry} = schema
const execute = promisify(execFile)
const defaultRepo = 'licpp/BiliMusic-Plugins'
const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/iu
const json = value => JSON.stringify(value, null, 2) + '\n'

async function gh(args, {stdin} = {}) {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- Use the author's configured GitHub CLI.
    const child = execFile('gh', args, {maxBuffer: 4 * 1024 * 1024}, (error, stdout, stderr) => {
      if (error) {
        const failure = new Error(`GitHub CLI failed: ${stderr.trim() || error.code}`)
        failure.missing = /HTTP 404\b/u.test(stderr)
        reject(failure)
      } else resolve(stdout.trim())
    })
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin.end(stdin)
  })
}

const githubSlug = async directory => {
  const {stdout} = await execute('git', ['remote', 'get-url', 'origin'], {cwd: directory}).catch(() => ({stdout: ''}))
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([^\s]+?)(?:\.git)?$/u.exec(stdout.trim())
  return match && repoPattern.test(match[1]) ? match[1] : undefined
}

async function discoverAsset(cli, sourceRepo, manifest) {
  if (!sourceRepo) throw new Error('Supply --release-url or configure a GitHub origin')
  for (const tag of [`v${manifest.version}`, manifest.version]) {
    const output = await cli(['release', 'view', tag, '--repo', sourceRepo, '--json', 'assets']).catch(error => {
      if (error.missing || /release not found/iu.test(error.message)) return undefined
      throw error
    })
    if (!output) continue
    const assets = JSON.parse(output).assets.filter(asset => asset.name.endsWith('.bmplugin'))
    const named = assets.find(asset => asset.name === `${manifest.id}-${manifest.version}.bmplugin`)
    if (named || assets.length === 1) return (named ?? assets[0]).url
    if (assets.length > 1) throw new Error('Release has multiple .bmplugin assets. Supply --release-url.')
  }
  throw new Error('No matching .bmplugin Release asset. Supply --release-url.')
}

async function readOptional(read) {
  try {
    return await read()
  } catch (error) {
    if (error.code === 'ENOENT' || error.missing) return undefined
    throw error
  }
}

export function mergeRelease(existing, draft, release) {
  for (const proposed of draft.releases ?? []) {
    if (proposed.version === release.version) continue
    const previous = existing?.releases.find(item => item.version === proposed.version)
    if (!isDeepStrictEqual(previous, proposed)) throw new Error(`Historical release metadata cannot be changed: ${proposed.version}`)
  }
  if (existing?.releases.some(item => item.version === release.version)) throw new Error(`Published release already exists: ${release.version}`)
  if (existing && compareVersions(existing.releases[0].version, release.version) >= 0) throw new Error('Release version must be newer than the current version')
  return {...existing, ...draft, releases: [release, ...(existing?.releases ?? [])]}
}

async function submissionBaseline(cli, repo) {
  const api = async (path, params = []) => JSON.parse(await cli(['api', path, ...params]))
  const upstream = await api(`repos/${repo}`)
  const head = await api(`repos/${repo}/git/ref/heads/${encodeURIComponent(upstream.default_branch)}`)
  return {
    upstream,
    sha: head.object.sha,
    read: file =>
      readOptional(async () => {
        const data = await api(`repos/${repo}/contents/${file}?ref=${head.object.sha}`)
        if (data.encoding !== 'base64' || data.type !== 'file' || data.size > 64 * 1024) throw new Error(`Unexpected registry file: ${file}`)
        return JSON.parse(Buffer.from(data.content, 'base64'))
      })
  }
}

function prBody(manifest, release, verified) {
  const safe = value => JSON.stringify(value, null, 2).replaceAll('`', '\\u0060').replaceAll('<', '\\u003c')
  return [
    `- Plugin: \`${manifest.id}@${manifest.version}\``,
    `- Package: ${release.size} bytes, SHA-256 \`${release.sha256}\``,
    `- Release: ${release.releaseUrl || '(supply --release-url or resolve from GitHub in live mode)'}`,
    '',
    '### Declared permissions',
    '',
    '```json',
    safe(manifest.permissions),
    '```',
    '',
    '### Author checks',
    '',
    '- [x] Local validation and tests',
    '- [x] Two builds with identical SHA-256',
    `- [${verified ? 'x' : ' '}] Release bytes and manifest match the local build`,
    '- [ ] Maintainer review, if flagged by the submission scan'
  ].join('\n')
}

async function openSubmission(cli, baseline, repo, files, title, body, manifest) {
  const api = async (path, params = [], input) => JSON.parse(await cli(['api', path, ...params], {stdin: input && JSON.stringify(input)}))
  const user = await api('user')
  let target = baseline.upstream.full_name
  let forkCreated = false
  if (user.login.toLowerCase() !== baseline.upstream.owner.login.toLowerCase()) {
    let fork = await readOptional(() => api(`repos/${user.login}/${baseline.upstream.name}`))
    if (!fork) {
      fork = await api(`repos/${repo}/forks`, ['--method', 'POST'])
      forkCreated = true
    } else if (fork.parent?.id !== baseline.upstream.id && fork.source?.id !== baseline.upstream.id) {
      throw new Error(`Existing repository ${fork.full_name} is unrelated to ${repo}`)
    }
    target = fork.full_name
  }

  const branch = `plugins/${manifest.id}/${manifest.version}-${randomBytes(4).toString('hex')}`
  const ref = `refs/heads/${branch}`
  for (let attempt = 0; ; attempt++) {
    try {
      await api(`repos/${target}/git/refs`, ['--method', 'POST', '-f', `ref=${ref}`, '-f', `sha=${baseline.sha}`])
      break
    } catch (error) {
      if (!forkCreated || attempt >= 7 || !/HTTP (?:404|409|422)\b/u.test(error.message)) throw error
      await new Promise(resolve => setTimeout(resolve, 1500))
    }
  }
  const input = {
    branch: {repositoryNameWithOwner: target, branchName: branch},
    message: {headline: title},
    expectedHeadOid: baseline.sha,
    fileChanges: {additions: Object.entries(files).map(([path, value]) => ({path, contents: Buffer.from(json(value)).toString('base64')}))}
  }
  await api('graphql', ['--input', '-'], {
    query: 'mutation ($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
    variables: {input}
  })
  return cli(['pr', 'create', '--repo', repo, '--head', target === baseline.upstream.full_name ? branch : `${user.login}:${branch}`, '--base', baseline.upstream.default_branch, '--title', title, '--body-file', '-'], {stdin: body})
}

export async function publishProject(directory, options = {}, dependencies = {}) {
  const {repo = defaultRepo, authorName, supportUrl, dryRun = false, registryDir} = options
  const {cli = gh, fetchAsset, log = console.log} = dependencies
  if (!repoPattern.test(repo)) throw new Error('Use --repo owner/name')
  if (registryDir && !dryRun) throw new Error('--registry-dir is only used for offline dry runs')
  if (options.releaseUrl) validateReleaseUrl(options.releaseUrl)

  await validateProject(directory)
  await testProject(directory)
  const built = await buildProject(directory, {write: false})
  const repeated = await buildProject(directory, {write: false})
  if (built.sha256 !== repeated.sha256 || !built.bytes.equals(repeated.bytes)) throw new Error('Local plugin builds are not reproducible')

  const {manifest} = built
  const {id, version, format, hostApiVersion, minAppVersion, platforms, permissions, dependencies: pluginDependencies, minWebView} = manifest
  const author = id.split('.')[0]
  const sourceRepo = await githubSlug(directory)
  const releaseUrl = options.releaseUrl ?? (dryRun ? undefined : await discoverAsset(cli, sourceRepo, manifest))
  const readLocal = path => readOptional(async () => JSON.parse(await readFile(path, 'utf8')))
  const draft = (await readLocal(join(directory, 'plugin.json'))) ?? {}
  if ((draft.id !== undefined && draft.id !== id) || (draft.author !== undefined && draft.author !== author)) throw new Error('Plugin draft must match the manifest namespace')
  const {releases: history = [], ...metadata} = draft
  if (!Array.isArray(history)) throw new Error('Plugin draft releases must be an array')
  const release = {
    version,
    format,
    hostApiVersion,
    minAppVersion,
    platforms,
    permissions,
    ...(pluginDependencies && {dependencies: pluginDependencies}),
    ...(minWebView && {minWebView}),
    changelog: history.find(item => item.version === version)?.changelog ?? [`Release ${version}.`],
    releaseUrl,
    sha256: built.sha256,
    size: built.bytes.length
  }
  if (!dryRun) {
    const remote = await downloadReleaseAsset(release, fetchAsset)
    if (!readPluginArchive(remote).files.get('manifest.json').equals(readPluginArchive(built.bytes).files.get('manifest.json'))) {
      throw new Error('Release manifest does not match the local build')
    }
  }
  const baseline = dryRun ? {read: path => (registryDir ? readLocal(join(registryDir, path)) : undefined)} : await submissionBaseline(cli, repo)
  const pluginPath = `plugins/packages/${id}/plugin.json`
  const authorPath = `plugins/authors/${author}.json`
  const [existing, previousAuthor] = await Promise.all([baseline.read(pluginPath), baseline.read(authorPath)])
  if (existing) validatePluginEntry(existing, false, 'source')
  if (previousAuthor) validateAuthor(previousAuthor, true)
  const repository = options.repository ?? metadata.repository ?? existing?.repository ?? (sourceRepo && `https://github.com/${sourceRepo}`)
  const plugin = mergeRelease(
    existing,
    {
      name: existing?.name ?? id,
      description: existing?.description ?? id,
      category: existing?.category ?? 'tool',
      keywords: existing?.keywords ?? [],
      ...metadata,
      id,
      author,
      ...(repository && {repository}),
      ...(supportUrl && {supportUrl}),
      releases: history
    },
    release
  )
  const authorEntry = {...(previousAuthor ?? {id: author, name: author, description: `Maintainer of ${id}.`}), ...(authorName && {name: authorName})}
  validateAuthor(authorEntry, true)
  if (releaseUrl) validatePluginEntry(plugin, false, 'source')
  else {
    const {releaseUrl, size, sha256, ...local} = release
    validatePluginEntry({...plugin, releases: [local, ...plugin.releases.slice(1)]}, false, 'source')
  }
  const files = {[pluginPath]: plugin}
  if (!isDeepStrictEqual(previousAuthor, authorEntry)) files[authorPath] = authorEntry
  const title = `Publish ${id} ${version}`
  const body = prBody(manifest, release, !dryRun)
  if (dryRun) {
    const note = registryDir ? 'Merged with the local registry checkout.' : 'Offline preview of proposed files. Live publication merges with the current upstream history.'
    log(json({repo, note, files, pullRequest: {title, body}}))
    return {files, title, body}
  }
  const url = await openSubmission(cli, baseline, repo, files, title, body, manifest)
  log(url)
  return {files, title, body, url}
}
