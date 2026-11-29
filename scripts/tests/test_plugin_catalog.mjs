import assert from 'node:assert/strict'
import {generateKeyPairSync, sign} from 'node:crypto'
import {cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {buildCatalog, createTrustMetadata, getPublicKeyBytes, verifyDistribution} from '../plugins/catalog.mjs'
import {getPackagePath, validatePluginManifest} from '../plugins/schema.mjs'

const fixtures = fileURLToPath(new URL('../../plugins/', import.meta.url))

async function workspace(t, copySource = false) {
  const root = await mkdtemp(join(tmpdir(), 'bilimusic-plugin-test-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const {privatePath, publicPath} = await testKeys(root, 'legacy')
  const source = copySource ? join(root, 'source') : fixtures
  if (copySource) await cp(fixtures, source, {recursive: true})
  const output = join(root, 'primary', 'plugin-registry')
  const expiresAt = Math.floor(Date.now() / 1000) + 600
  const options = {source, output, privateKey: privatePath, revision: 1, expiresAt, firstRelease: true}
  return {root, source, options, output, publicPath}
}

async function testKeys(root, name) {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519')
  assert.equal(getPublicKeyBytes(publicKey).length, 32)
  const privatePath = join(root, `${name}-private.pem`)
  const publicPath = join(root, `${name}-public.pem`)
  await Promise.all([writeFile(privatePath, privateKey.export({type: 'pkcs8', format: 'pem'})), writeFile(publicPath, publicKey.export({type: 'spki', format: 'pem'}))])
  return {privateKey, privatePath, publicPath}
}

async function writeSigned(path, payload, key) {
  const bytes = Buffer.from(JSON.stringify(payload))
  await writeFile(path, JSON.stringify({payload: bytes.toString('base64'), signature: sign(null, bytes, key).toString('base64')}))
}

test('official and example packages share a deterministic, verifiable catalog across mirrors', async t => {
  const {options, output, root, publicPath} = await workspace(t)
  const primary = await buildCatalog(options)
  const mirror = join(root, 'mirror', 'plugin-registry')
  await buildCatalog({...options, output: mirror})

  assert.deepEqual(await verifyDistribution({directory: output, publicKey: publicPath}), primary)
  if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o777, 0o755)
  assert.deepEqual(await verifyDistribution({directory: mirror, publicKey: publicPath}), primary)
  for (const file of ['catalog.json', 'index.json']) {
    assert.deepEqual(await readFile(join(output, file)), await readFile(join(mirror, file)))
  }
  for (const id of ['bilimusic.bili', 'bilimusic.daily', 'bilimusic.feed', 'bilimusic.qq', 'bilimusic.netease', 'bilimusic-examples.lantern']) {
    assert.ok(
      primary.plugins.some(plugin => plugin.id === id),
      id
    )
  }
  assert.deepEqual(primary.plugins.find(plugin => plugin.id === 'bilimusic.daily').releases[0].permissions, ['recommendation-account'])
  assert.equal(primary.plugins.find(plugin => plugin.id === 'bilimusic-examples.lantern').category, 'theme')
  await assert.rejects(buildCatalog(options), /output already exists/)
})

test('an altered or expired catalog and an altered package fail verification', async t => {
  const {options, output, publicPath, root} = await workspace(t)
  const catalog = await buildCatalog(options)
  const verify = extra => verifyDistribution({directory: output, publicKey: publicPath, ...extra})
  await assert.rejects(verify({now: catalog.expiresAt}), /expired/)
  const wrongKey = generateKeyPairSync('ed25519').publicKey.export({type: 'spki', format: 'pem'})
  const wrongKeyPath = join(root, 'wrong.pem')
  await writeFile(wrongKeyPath, wrongKey)
  await assert.rejects(verify({publicKey: wrongKeyPath}), /Invalid catalog signature/)

  const indexPath = join(output, 'index.json')
  const originalIndex = await readFile(indexPath)
  await writeFile(indexPath, '{}')
  await assert.rejects(verify(), /index differs/)
  await writeFile(indexPath, originalIndex)

  const plugin = catalog.plugins[0]
  const packagePath = join(output, getPackagePath(plugin, plugin.releases[0]))
  const altered = await readFile(packagePath)
  altered[0] = 0
  await writeFile(packagePath, altered)
  await assert.rejects(verify(), /Package integrity check failed/)
})

test('opting into epoch-zero v2 leaves the legacy distribution bytes and catalog unchanged', async t => {
  const {root, options, output, publicPath} = await workspace(t)
  const legacy = await buildCatalog(options)
  const directory = join(root, 'dual')
  assert.deepEqual(await buildCatalog({...options, output: directory, publishV2: true}), legacy)
  for (const file of ['catalog.json', 'index.json']) {
    assert.deepEqual(await readFile(join(directory, file)), await readFile(join(output, file)))
  }
  const verify = extra => verifyDistribution({directory, publicKey: publicPath, ...extra})
  assert.deepEqual(await verify(), legacy)
  assert.deepEqual(await verify({verifyV2: true}), legacy)
  const envelope = JSON.parse(await readFile(join(directory, 'catalog-v2.json')))
  const payload = Buffer.from(envelope.payload, 'base64')
  assert.deepEqual(await readFile(join(directory, 'index-v2.json')), payload)
  const v2 = JSON.parse(payload)
  assert.equal(v2.schemaVersion, 2)
  assert.equal(v2.signingEpoch, 0)
  assert.deepEqual(
    v2.plugins,
    legacy.plugins.map(entry => ({hostApiVersion: 1, entry}))
  )
  await assert.rejects(verifyDistribution({directory: output, publicKey: publicPath, verifyV2: true}), /ENOENT/)
})

test('a root-authorized rotation keeps serving clients with the original v1 publishing key', async t => {
  const {root, options, output, publicPath} = await workspace(t)
  const recovery = await testKeys(root, 'recovery')
  const next = await testKeys(root, 'publish')
  const trust = join(root, 'trust.json')
  await createTrustMetadata({output: trust, recoveryPrivateKey: recovery.privatePath, publicKey: next.publicPath, epoch: 1})
  await buildCatalog({...options, publishV2: true})

  const directory = join(root, 'rotated')
  const rotation = {
    ...options,
    output: directory,
    firstRelease: false,
    previous: output,
    revision: 2,
    publishV2: true,
    privateKey: next.privatePath,
    legacyPrivateKey: options.privateKey,
    trust,
    recoveryPublicKey: recovery.publicPath
  }
  const catalog = await buildCatalog(rotation)
  const verify = extra => verifyDistribution({directory, publicKey: publicPath, ...extra})
  assert.deepEqual(await verify(), catalog)
  assert.deepEqual(await verify({verifyV2: true, recoveryPublicKey: recovery.publicPath}), catalog)
  await assert.rejects(verify({verifyV2: true}), /requires --recovery-public-key/)
  await assert.rejects(verify({verifyV2: true, recoveryPublicKey: next.publicPath}), /Invalid trust metadata signature/)
  await assert.rejects(verify({publicKey: next.publicPath}), /Invalid catalog signature/)
  await assert.rejects(buildCatalog({...rotation, output: join(root, 'decrease'), previous: directory, revision: 3, trust: undefined, privateKey: options.privateKey}), /signing epoch cannot decrease/)
  const sameEpoch = await testKeys(root, 'same-epoch')
  const sameEpochTrust = join(root, 'same-epoch-trust.json')
  await createTrustMetadata({output: sameEpochTrust, recoveryPrivateKey: recovery.privatePath, publicKey: sameEpoch.publicPath, epoch: 1})
  await assert.rejects(buildCatalog({...rotation, output: join(root, 'same-epoch-rotation'), previous: directory, revision: 3, trust: sameEpochTrust, privateKey: sameEpoch.privatePath}), /requires a new signing epoch/)
})

test('recovery without the old private key preserves exact legacy files until their original expiry', async t => {
  const {root, source, options, output, publicPath} = await workspace(t, true)
  const recovery = await testKeys(root, 'recovery')
  const replacement = await testKeys(root, 'replacement')
  const trust = join(root, 'trust.json')
  await createTrustMetadata({output: trust, recoveryPrivateKey: recovery.privatePath, publicKey: replacement.publicPath, epoch: 1})
  const legacy = await buildCatalog(options)
  // Only the legacy public key and its known-good publication are available.
  await rm(options.privateKey)
  const registryPath = join(source, 'registry.json')
  const registry = JSON.parse(await readFile(registryPath))
  const revocation = {id: 'bilimusic.bili', version: '1.0.0'}
  const revoked = [...(registry.revoked ?? []).filter(item => item.id !== revocation.id || item.version !== revocation.version), revocation]
  await writeFile(registryPath, JSON.stringify({...registry, revoked}))

  const directory = join(root, 'recovered')
  const recoveryBuild = {
    ...options,
    output: directory,
    privateKey: replacement.privatePath,
    previousPublicKey: publicPath,
    previous: output,
    firstRelease: false,
    revision: 2,
    expiresAt: legacy.expiresAt + 120,
    publishV2: true,
    preserveLegacy: true,
    trust,
    recoveryPublicKey: recovery.publicPath
  }
  const recovered = await buildCatalog(recoveryBuild)
  assert.ok(recovered.revoked.some(item => item.id === revocation.id && item.version === revocation.version))
  for (const name of ['catalog.json', 'index.json']) {
    assert.deepEqual(await readFile(join(directory, name)), await readFile(join(output, name)))
  }
  const indexPath = join(directory, 'index-v2.json')
  const index = await readFile(indexPath)
  const envelope = JSON.parse(await readFile(join(directory, 'catalog-v2.json')))
  assert.deepEqual(index, Buffer.from(envelope.payload, 'base64'))
  const {revision, signingEpoch, schemaVersion, revoked: newRevocations} = JSON.parse(index)
  assert.equal(revision, 2)
  assert.equal(signingEpoch, 1)
  assert.equal(schemaVersion, 2)
  assert.deepEqual(newRevocations, recovered.revoked)

  const verify = extra => verifyDistribution({directory, publicKey: publicPath, ...extra})
  assert.deepEqual(await verify(), legacy)
  await assert.rejects(verify({now: legacy.expiresAt}), /expired/)
  const v2 = {verifyV2: true, recoveryPublicKey: recovery.publicPath, now: legacy.expiresAt}
  await assert.rejects(verify(v2), /expired/)
  assert.deepEqual(await verify({...v2, allowExpiredLegacy: true}), recovered)

  await writeFile(indexPath, Buffer.concat([index, Buffer.from(' ')]))
  await assert.rejects(verify({...v2, allowExpiredLegacy: true}), /V2 website index differs/)
  assert.deepEqual(await verify(), legacy)
  await writeFile(indexPath, index)

  await writeFile(registryPath, JSON.stringify(registry))
  await assert.rejects(buildCatalog({...recoveryBuild, previous: directory, output: join(root, 'revocation-removed'), revision: 3}), /Revocation cannot be removed/)
})

test('a bad trust envelope, epoch or host API declaration cannot be published or verified', async t => {
  const {root, options, output, publicPath} = await workspace(t)
  const recovery = await testKeys(root, 'recovery')
  const publisher = await testKeys(root, 'publisher')
  const trust = join(root, 'trust.json')
  const create = extra => createTrustMetadata({output: trust, recoveryPrivateKey: recovery.privatePath, publicKey: publisher.publicPath, epoch: 1, ...extra})
  await assert.rejects(create({publicKey: recovery.publicPath}), /must be distinct/)
  await assert.rejects(create({epoch: -1}), /trust metadata epoch/)
  const activation = await create()

  const publish = {verifyV2: true, recoveryPublicKey: recovery.publicPath}
  const dual = {...options, privateKey: publisher.privatePath, legacyPrivateKey: options.privateKey, publishV2: true, trust, recoveryPublicKey: recovery.publicPath}
  await writeSigned(trust, {...activation, extra: 1}, recovery.privateKey)
  await assert.rejects(buildCatalog(dual), /Invalid trust metadata fields/)
  await writeSigned(trust, {...activation, epoch: 0}, recovery.privateKey)
  await assert.rejects(buildCatalog(dual), /Invalid trust metadata epoch/)
  await writeSigned(trust, activation, recovery.privateKey)
  await buildCatalog(dual)
  const verify = () => verifyDistribution({directory: output, publicKey: publicPath, ...publish})
  const file = join(output, 'catalog-v2.json')
  const catalog = JSON.parse(Buffer.from(JSON.parse(await readFile(file)).payload, 'base64'))
  await writeSigned(file, {...catalog, signingEpoch: 2}, publisher.privateKey)
  await assert.rejects(verify(), /does not match trust metadata/)
  await writeSigned(file, {...catalog, plugins: [{...catalog.plugins[0], hostApiVersion: 2}, ...catalog.plugins.slice(1)]}, publisher.privateKey)
  await assert.rejects(verify(), /Invalid plugin host API version/)
})

test('updates require increasing revisions, preserve published versions, and keep revocations', async t => {
  const {options, output, root, source} = await workspace(t, true)
  await buildCatalog(options)
  const nextOutput = join(root, 'candidate', 'plugin-registry')
  const next = {...options, firstRelease: false, previous: output, output: nextOutput}
  await assert.rejects(buildCatalog(next), /revision must increase/)

  const sampleTheme = join(source, 'packages', 'bilimusic-examples.lantern', '1.0.0.json')
  const originalManifest = await readFile(sampleTheme)
  const manifest = JSON.parse(originalManifest)
  manifest.contribution.tokens.accent = manifest.contribution.tokens.accent === '#001122' ? '#004455' : '#001122'
  await writeFile(sampleTheme, JSON.stringify(manifest))
  await assert.rejects(buildCatalog({...next, revision: 2}), /Published release cannot be replaced/)
  await writeFile(sampleTheme, originalManifest)

  const registryPath = join(source, 'registry.json')
  const originalRegistry = JSON.parse(await readFile(registryPath))
  const revocation = {id: 'bilimusic.bili', version: '1.0.0'}
  const revoked = [...(originalRegistry.revoked ?? []).filter(item => item.id !== revocation.id || item.version !== revocation.version), revocation]
  await writeFile(registryPath, JSON.stringify({...originalRegistry, revoked}))
  const biliFolder = join(source, 'packages', 'bilimusic.bili')
  const biliMetadata = JSON.parse(await readFile(join(biliFolder, 'plugin.json')))
  const biliManifest = JSON.parse(await readFile(join(biliFolder, '1.0.0.json')))
  const version = `${Math.max(...biliMetadata.releases.map(release => Number(release.version.split('.')[0]))) + 1}.0.0`
  biliMetadata.releases.unshift({...biliMetadata.releases[0], version, changelog: ['更新插件。']})
  await writeFile(join(biliFolder, 'plugin.json'), JSON.stringify(biliMetadata))
  await writeFile(join(biliFolder, `${version}.json`), JSON.stringify({...biliManifest, version}))
  const updated = await buildCatalog({...next, revision: 2})
  assert.ok(updated.revoked.some(item => item.id === revocation.id && item.version === revocation.version))
  const updatedVersions = updated.plugins.find(plugin => plugin.id === 'bilimusic.bili').releases.map(release => release.version)
  assert.ok(updatedVersions.includes('1.0.0'))
  assert.ok(updatedVersions.includes(version))
  await writeFile(registryPath, JSON.stringify({schemaVersion: 1, revoked: []}))
  await assert.rejects(buildCatalog({...next, previous: nextOutput, output: join(root, 'replaced'), revision: 3}), /Revocation cannot be removed/)
})

test('manifests are declarative and provider permissions are reserved for official plugins', () => {
  const manifest = {schemaVersion: 1, id: 'community.accent', version: '1.0.0', contribution: {kind: 'theme', tokens: {accent: '#ff8800'}}}
  assert.equal(validatePluginManifest(manifest), manifest)
  assert.throws(() => validatePluginManifest({...manifest, script: 'index.js'}), /manifest fields/)
  assert.throws(() => validatePluginManifest({...manifest, id: '../accent'}), /plugin id/)
  assert.throws(() => validatePluginManifest({...manifest, contribution: {kind: 'recommendation', provider: 'netease'}}), /reserved built-in provider/)
  assert.throws(() => validatePluginManifest({...manifest, id: 'bilimusic.bili'}), /reserved first-party contribution/)
  assert.throws(() => validatePluginManifest({...manifest, contribution: {kind: 'theme', tokens: {accent: 'url(https://example.com)'}}}), /theme accent/)
})

test('registry asset validation rejects symlinks, mislabeled files and foreign asset paths', async t => {
  const {options, source} = await workspace(t, true)
  const id = 'bilimusic-examples.lantern'
  const metadataPath = join(source, 'packages', id, 'plugin.json')
  const metadata = JSON.parse(await readFile(metadataPath))
  const assets = join(source, 'assets', id)
  const asset = join(assets, 'unsafe-fixture.png')
  await mkdir(assets, {recursive: true})

  metadata.icon = 'assets/another.publisher/preview.png'
  await writeFile(metadataPath, JSON.stringify(metadata))
  await assert.rejects(buildCatalog(options), /Invalid asset owner/)

  metadata.icon = `assets/${id}/unsafe-fixture.png`
  await writeFile(metadataPath, JSON.stringify(metadata))
  await symlink(metadataPath, asset)
  await assert.rejects(buildCatalog(options), /Invalid file or file size/)
  await rm(asset)
  await writeFile(asset, '<script></script>')
  await assert.rejects(buildCatalog(options), /Invalid image type/)
})
