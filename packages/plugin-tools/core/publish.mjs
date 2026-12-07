import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {readPluginArchive} from './archive.mjs'
import {validateAuthor, validatePluginEntry} from './catalog.mjs'
import {downloadReleaseAsset, validateReleaseUrl} from '../release-asset.mjs'
import {
  defaultRegistryRepo, discoverAsset, gh, githubSlug, json, mergeRelease,
  openSubmission, prBody, readOptional, repoPattern, submissionBaseline
} from './submission.mjs'

export async function publishArtifact({directory, manifest, bytes, sha256, options = {}, dependencies = {}}) {
  const {repo = defaultRegistryRepo, dryRun = false} = options
  const {cli = gh, fetchAsset, log = console.log} = dependencies
  assertOptions(repo, options)

  const sourceRepo = await githubSlug(directory)
  const releaseUrl = await resolveReleaseUrl(options, dryRun, sourceRepo, manifest, cli)
  const draft = await readDraft(directory)
  const author = manifest.id.split('.')[0]
  const {history, metadata} = describeDraft(draft, manifest, author)
  const release = createRelease({manifest, bytes, sha256, releaseUrl, history})
  if (!dryRun) await verifyRelease(release, bytes, fetchAsset)

  const baseline = dryRun ? offlineBaseline(options.registryDir) : await submissionBaseline(cli, repo)
  const entry = await buildRegistryEntry({baseline, manifest, author, metadata, history, release, options, sourceRepo})
  const files = {[entry.pluginPath]: entry.plugin}
  if (!isDeepStrictEqual(entry.previousAuthor, entry.authorEntry)) files[entry.authorPath] = entry.authorEntry
  return submitOrPreview({files, manifest, release, dryRun, registryDir: options.registryDir, repo, cli, baseline, log})
}

function assertOptions(repo, options) {
  if (!repoPattern.test(repo)) throw new Error('Use --repo owner/name')
  if (options.registryDir && !options.dryRun) throw new Error('--registry-dir is only used for offline dry runs')
  if (options.releaseUrl) validateReleaseUrl(options.releaseUrl)
}

async function resolveReleaseUrl(options, dryRun, sourceRepo, manifest, cli) {
  if (options.releaseUrl) return options.releaseUrl
  return dryRun ? undefined : discoverAsset(cli, sourceRepo, manifest)
}

async function readDraft(directory) {
  return (await readOptional(async () => JSON.parse(await readFile(join(directory, 'plugin.json'), 'utf8')))) ?? {}
}

function describeDraft(draft, manifest, author) {
  if ((draft.id !== undefined && draft.id !== manifest.id) || (draft.author !== undefined && draft.author !== author)) {
    throw new Error('Plugin draft must match the manifest namespace')
  }
  const {releases = [], ...metadata} = draft
  if (!Array.isArray(releases)) throw new Error('Plugin draft releases must be an array')
  return {history: releases, metadata}
}

function createRelease({manifest, bytes, sha256, releaseUrl, history}) {
  const {version, format, hostApiVersion, minAppVersion, platforms, permissions, dependencies, minWebView} = manifest
  return {
    version,
    format,
    hostApiVersion,
    minAppVersion,
    platforms,
    permissions,
    ...(dependencies && {dependencies}),
    ...(minWebView && {minWebView}),
    changelog: history.find(item => item.version === version)?.changelog ?? [`Release ${version}.`],
    releaseUrl,
    sha256,
    size: bytes.length
  }
}

async function verifyRelease(release, bytes, fetchAsset) {
  const remote = await downloadReleaseAsset(release, fetchAsset)
  const local = readPluginArchive(bytes).files.get('manifest.json')
  if (!readPluginArchive(remote).files.get('manifest.json').equals(local)) throw new Error('Release manifest does not match the local build')
}

function offlineBaseline(registryDir) {
  return {
    read: path => (registryDir
      ? readOptional(async () => JSON.parse(await readFile(join(registryDir, path), 'utf8')))
      : undefined)
  }
}

async function buildRegistryEntry({baseline, manifest, author, metadata, history, release, options, sourceRepo}) {
  const pluginPath = `plugins/packages/${manifest.id}/plugin.json`
  const authorPath = `plugins/authors/${author}.json`
  const [existing, previousAuthor] = await Promise.all([baseline.read(pluginPath), baseline.read(authorPath)])
  if (existing) validatePluginEntry(existing, false, 'source')
  if (previousAuthor) validateAuthor(previousAuthor, true)
  const repository = options.repository ?? metadata.repository ?? existing?.repository ?? (sourceRepo && `https://github.com/${sourceRepo}`)
  const plugin = mergeRelease(
    existing,
    {
      name: existing?.name ?? manifest.id,
      description: existing?.description ?? manifest.id,
      category: existing?.category ?? 'tool',
      keywords: existing?.keywords ?? [],
      ...metadata,
      id: manifest.id,
      author,
      ...(repository && {repository}),
      ...(options.supportUrl && {supportUrl: options.supportUrl}),
      releases: history
    },
    release
  )
  const authorEntry = {...(previousAuthor ?? {id: author, name: author, description: `Maintainer of ${manifest.id}.`}), ...(options.authorName && {name: options.authorName})}
  validateAuthor(authorEntry, true)
  validateReleaseEntry(plugin, release)
  return {plugin, pluginPath, authorPath, previousAuthor, authorEntry}
}

function validateReleaseEntry(plugin, release) {
  if (release.releaseUrl) return validatePluginEntry(plugin, false, 'source')
  const {releaseUrl, size, sha256, ...local} = release
  return validatePluginEntry({...plugin, releases: [local, ...plugin.releases.slice(1)]}, false, 'source')
}

async function submitOrPreview({files, manifest, release, dryRun, registryDir, repo, cli, baseline, log}) {
  const title = `Publish ${manifest.id} ${manifest.version}`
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
