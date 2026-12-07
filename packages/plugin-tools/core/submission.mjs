import {execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {isDeepStrictEqual, promisify} from 'node:util'
import {compareVersions} from './catalog.mjs'

const execute = promisify(execFile)
export const defaultRegistryRepo = 'licpp/BiliMusic-Plugins'
export const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/iu
export const json = value => JSON.stringify(value, null, 2) + '\n'

export async function gh(args, {stdin} = {}) {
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

export const githubSlug = async directory => {
  const {stdout} = await execute('git', ['remote', 'get-url', 'origin'], {cwd: directory}).catch(() => ({stdout: ''}))
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([^\s]+?)(?:\.git)?$/u.exec(stdout.trim())
  return match && repoPattern.test(match[1]) ? match[1] : undefined
}

export async function discoverAsset(cli, sourceRepo, manifest) {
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

export async function readOptional(read) {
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

export async function submissionBaseline(cli, repo) {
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

export function prBody(manifest, release, verified) {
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

export async function openSubmission(cli, baseline, repo, files, title, body, manifest) {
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
    fileChanges: {additions: Object.entries(files).map(([path, value]) => ({path, contents: submissionContents(value)}))}
  }
  await api('graphql', ['--input', '-'], {
    query: 'mutation ($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
    variables: {input}
  })
  return cli(['pr', 'create', '--repo', repo, '--head', target === baseline.upstream.full_name ? branch : `${user.login}:${branch}`, '--base', baseline.upstream.default_branch, '--title', title, '--body-file', '-'], {stdin: body})
}

// JSON files are pretty-printed; binary values (marketplace images) are sent as-is.
function submissionContents(value) {
  return Buffer.from(value instanceof Uint8Array ? value : json(value)).toString('base64')
}
