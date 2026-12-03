// Public verification runs on the publishing workstation, independently of
// server-to-GitHub connectivity. No API credentials are accepted or needed.
import {readFile, writeFile, rename} from 'node:fs/promises'
import {verifyPublicAsset, probePublicAsset, uploadProofMatches} from './download_release_asset.mjs'

const [planPath, reportPath, planDigest] = process.argv.slice(2)
if (!planPath || !reportPath || !/^[a-f0-9]{64}$/.test(planDigest || '')) throw new Error('Usage: node verify_release_downloads.mjs plan.json report.json plan-sha256')
const plan = JSON.parse(await readFile(planPath, 'utf8'))
const downloads = plan.manifest.platforms.flatMap(platform => platform.channels.map(channel => ({platform, channel})))
// In a same-version patch, the untouched downloads still belong to the live manifest.
const supportedIds = ['mac', 'mac-intel', 'windows', 'windows-arm64', 'android', 'ios', 'ohos', 'android-large', 'android-large-armv7', 'linux-x64-appimage', 'linux-x64-deb']
const retiredIds = ['linux-arm64-appimage', 'linux-arm64-deb']
if (plan.previous?.version === plan.manifest.version) {
  supportedIds.push(...retiredIds.filter(id => plan.previous?.platforms?.some(platform => platform.id === id)))
}
const ids = plan.manifest.platforms.map(p => p.id)
if (
  downloads.length !== ids.length * 2 ||
  new Set(ids).size !== ids.length ||
  !['mac', 'windows', 'android', 'ios'].every(id => ids.includes(id)) ||
  ids.some(id => !supportedIds.includes(id)) ||
  plan.manifest.platforms.some(p => p.channels.length !== 2 || new Set(p.channels.map(c => c.id)).size !== 2 || p.channels.some(c => !['github', 'gitee'].includes(c.id)))
)
  throw new Error('Expected both public downloads for every distinct supported platform and architecture')
const uniqueDownloads = new Map()
for (const entry of downloads) {
  const existing = uniqueDownloads.get(entry.channel.url)
  if (existing) {
    const pair = [entry.platform, existing.platform]
    const isUniversalPair =
      pair
        .map(p => p.id)
        .sort()
        .join(':') === 'android-large:android-large-armv7' &&
      pair.every(p => p.architecture === 'ARM64 / ARMv7') &&
      ['file', 'size', 'sha256', 'version', 'build'].every(key => pair[0][key] === pair[1][key]) &&
      existing.channel.id === entry.channel.id
    if (!isUniversalPair) throw new Error('Unexpected duplicate public download URL')
  }
  if (!existing || entry.platform.id === 'android-large') uniqueDownloads.set(entry.channel.url, entry)
}
const inputIndex = process.argv.indexOf('--verification-input')
const work = inputIndex >= 0 ? JSON.parse(await readFile(process.argv[inputIndex + 1], 'utf8')) : [...uniqueDownloads.values()]
const proofIndex = process.argv.indexOf('--upload-proof')
const uploadReport = proofIndex >= 0 ? JSON.parse(await readFile(process.argv[proofIndex + 1], 'utf8')) : undefined
if (uploadReport && uploadReport.planDigest !== planDigest) throw Error('Upload proofs belong to another release plan')
const fullAudit = process.argv.includes('--full-download')
const sourceProof = (platform, channel) => uploadReport?.verifiedAssets?.[channel.id + ':' + platform.file]
const results = []
try {
  const partial = JSON.parse(await readFile(reportPath + '.partial', 'utf8'))
  if (partial.planDigest === planDigest)
    for (const item of partial.results || []) {
      const target = work.find(x => x.channel.url === item.url)
      if (!target || results.some(r => r.url === item.url) || item.size !== target.platform.size || item.sha256 !== target.platform.sha256) continue
      const full = (item.verification || 'full-download') === 'full-download'
      if (target.method) {
        if (full && target.method === 'full-download' && JSON.stringify(item.uploadProof) === JSON.stringify(target.githubProof ?? undefined)) results.push(item)
        continue
      }
      if (full || (!fullAudit && item.verification === 'uploaded-hash-and-public-headers' && uploadProofMatches(item.uploadProof, target.platform, target.channel) && JSON.stringify(item.uploadProof) === JSON.stringify(sourceProof(target.platform, target.channel)))) results.push(item)
    }
} catch {
  /* Missing or interrupted checkpoint; completed final proof stays atomic. */
}
let checkpoint = Promise.resolve()
function saveCheckpoint() {
  const value = JSON.stringify({planDigest, results: [...results]})
  checkpoint = checkpoint.then(() => writeFile(reportPath + '.partial.tmp', value)).then(() => rename(reportPath + '.partial.tmp', reportPath + '.partial'))
  return checkpoint
}
async function worker() {
  while (work.length) {
    const {platform, channel, method, githubProof, historical} = work.shift()
    if (results.some(r => r.url === channel.url)) continue
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const proof = sourceProof(platform, channel)
        if (method) {
          const result = method === 'full-download' ? await verifyPublicAsset(platform, channel) : await probePublicAsset(platform, channel, githubProof, undefined, historical)
          results.push({...result, verification: method, uploadProof: githubProof ?? undefined})
        } else {
          results.push(!fullAudit && uploadProofMatches(proof, platform, channel) ? await probePublicAsset(platform, channel, proof) : await verifyPublicAsset(platform, channel))
        }
        await saveCheckpoint()
        console.log(JSON.stringify({downloadVerified: platform.file, channel: channel.id}))
        break
      } catch (error) {
        if (attempt === 2) throw new Error(`Public download verification failed: ${platform.id}/${channel.id}: ${error.message}`)
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
    }
  }
}
const workers = await Promise.allSettled(Array.from({length: (uploadReport || inputIndex >= 0) && !fullAudit ? 4 : 2}, worker))
await checkpoint
const failed = workers.find(result => result.status === 'rejected')
if (failed) throw failed.reason
await writeFile(reportPath + '.tmp', JSON.stringify({planDigest, results, verifiedAt: new Date().toISOString()}, null, 2) + '\n')
await rename(reportPath + '.tmp', reportPath)
