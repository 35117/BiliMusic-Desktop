import {createPrivateKey, createPublicKey, createHash, generateKeyPairSync, sign, verify} from 'node:crypto'
import {chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {isDeepStrictEqual, parseArgs} from 'node:util'
import {assetLimit, catalogLimit, getAssetPaths, getPackagePath, packageLimit, trustLimit, validateAuthor, validateCatalog, validateCatalogV2, validatePackageForRelease, validatePluginEntry, validateTrustMetadata} from './schema.mjs'

const registryRoot = fileURLToPath(new URL('../../plugins/', import.meta.url))
const maxPayload = Math.floor((catalogLimit * 3) / 4) - 128
const publicKeyPrefix = Buffer.from('302a300506032b6570032100', 'hex')
const secondsNow = () => Math.floor(Date.now() / 1000)

function jsonBytes(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function readFileBounded(path, maxBytes) {
  const metadata = await lstat(path)
  if (!metadata.isFile() || metadata.size > maxBytes) throw new Error(`Invalid file or file size: ${path}`)
  const bytes = await readFile(path)
  if (bytes.length > maxBytes) throw new Error(`File exceeds size limit: ${path}`)
  return bytes
}

async function readJson(path, maxBytes) {
  try {
    return JSON.parse(await readFileBounded(path, maxBytes))
  } catch (error) {
    throw new Error(`Unable to read JSON: ${path}`, {cause: error})
  }
}

function getRegistryFolder(source, path) {
  return lstat(join(source, path)).then(file => {
    if (!file.isDirectory()) throw new Error(`Expected registry directory: ${path}`)
    return join(source, path)
  })
}

function validateImage(path, bytes) {
  const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  const jpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
  const webp = bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  if (!((path.endsWith('.png') && png) || (/\.jpe?g$/u.test(path) && jpeg) || (path.endsWith('.webp') && webp))) {
    throw new Error(`Invalid image type: ${path}`)
  }
}

async function readRegistry(source, revision, expiresAt) {
  const registry = await readJson(join(source, 'registry.json'), packageLimit)
  if (registry?.schemaVersion !== 1 || Object.keys(registry).some(field => field !== 'schemaVersion' && field !== 'revoked')) {
    throw new Error('Invalid source registry')
  }
  const authorsPath = await getRegistryFolder(source, 'authors')
  const authors = await Promise.all(
    (await readdir(authorsPath)).sort().map(async name => {
      const author = await readJson(join(authorsPath, name), packageLimit)
      validateAuthor(author)
      if (name !== `${author.id}.json`) throw new Error(`Author ID must match its filename: ${name}`)
      return author
    })
  )

  const content = new Map()
  const pluginsPath = await getRegistryFolder(source, 'packages')
  const plugins = await Promise.all(
    (await readdir(pluginsPath)).sort().map(async name => {
      const pluginPath = await getRegistryFolder(pluginsPath, name)
      const metadata = await readJson(join(pluginPath, 'plugin.json'), packageLimit)
      validatePluginEntry(metadata)
      if (metadata.id !== name) throw new Error(`Plugin ID must match its directory: ${name}`)
      const releases = await Promise.all(
        metadata.releases.map(async release => {
          const manifest = await readJson(join(pluginPath, `${release.version}.json`), packageLimit)
          validatePackageForRelease(manifest, metadata, release)
          const bytes = jsonBytes(manifest)
          const published = {...release, sha256: sha256(bytes), size: bytes.length}
          content.set(getPackagePath(metadata, published), bytes)
          return published
        })
      )
      const assets = getAssetPaths(metadata)
      if (assets.size > 0) {
        const assetsPath = await getRegistryFolder(await getRegistryFolder(source, 'assets'), metadata.id)
        await Promise.all(
          [...assets].map(async path => {
            const bytes = await readFileBounded(join(assetsPath, path.split('/').at(-1)), assetLimit)
            validateImage(path, bytes)
            content.set(path, bytes)
          })
        )
      }
      return {...metadata, releases}
    })
  )

  const catalog = {schemaVersion: 1, revision, expiresAt, authors, plugins, revoked: registry.revoked ?? []}
  validateCatalog(catalog)
  return {catalog, content}
}

async function loadKey(path, kind) {
  const buffer = await readFile(path)
  const key = kind === 'private' ? createPrivateKey(buffer) : createPublicKey(buffer)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 key')
  return key
}

export function getPublicKeyBytes(key) {
  const der = key.export({format: 'der', type: 'spki'})
  if (der.length !== publicKeyPrefix.length + 32 || !der.subarray(0, publicKeyPrefix.length).equals(publicKeyPrefix)) {
    throw new Error('Expected an Ed25519 public key')
  }
  return der.subarray(publicKeyPrefix.length)
}

function decodeBase64(text, maxBytes) {
  if (typeof text !== 'string' || text.length > Math.ceil(maxBytes / 3) * 4) throw new Error('Invalid base64 field')
  const bytes = Buffer.from(text, 'base64')
  if (bytes.length === 0 || bytes.length > maxBytes || bytes.toString('base64') !== text) throw new Error('Invalid base64 field')
  return bytes
}

function signEnvelope(payload, signer, limit) {
  const envelope = jsonBytes({payload: payload.toString('base64'), signature: sign(null, payload, signer).toString('base64')})
  if (envelope.length > limit) throw new Error('The signed envelope exceeds its size limit')
  return envelope
}

function verifyEnvelope(bytes, key, limit, label) {
  const envelope = JSON.parse(bytes)
  if (!envelope || Object.keys(envelope).length !== 2) throw new Error(`Invalid signed ${label} envelope`)
  const payload = decodeBase64(envelope.payload, limit)
  const signature = decodeBase64(envelope.signature, 64)
  if (signature.length !== 64 || !verify(null, payload, key, signature)) throw new Error(`Invalid ${label} signature`)
  return payload
}

async function verifyLegacyCatalog(reader, key, now, allowExpired = false) {
  const signed = await reader('catalog.json', catalogLimit)
  const payload = verifyEnvelope(signed, key, maxPayload, 'catalog')
  const index = await reader('index.json', maxPayload)
  if (!index.equals(payload)) throw new Error('Website index differs from signed catalog')
  const catalog = JSON.parse(payload)
  validateCatalog(catalog)
  checkExpiry(catalog, now, allowExpired)
  return {catalog, signed, index}
}

function openTrustMetadata(bytes, recoveryPublicKey) {
  const trust = JSON.parse(verifyEnvelope(bytes, recoveryPublicKey, trustLimit, 'trust metadata'))
  validateTrustMetadata(trust)
  const raw = decodeBase64(trust.publicKey, 32)
  if (raw.length !== 32 || raw.equals(getPublicKeyBytes(recoveryPublicKey))) {
    throw new Error('Publishing and recovery keys must be distinct Ed25519 keys')
  }
  const publicKey = createPublicKey({key: Buffer.concat([publicKeyPrefix, raw]), format: 'der', type: 'spki'})
  return {epoch: trust.epoch, publicKey}
}

async function verifyCatalogV2(reader, legacyPublicKey, recoveryPublicKey, now, allowExpired = false) {
  // The root-signed trust object selects the key first. Epoch 0 uses the
  // original public key embedded in existing clients.
  const trust = await reader('trust.json', trustLimit).catch(error => {
    if (error.code === 'ENOENT' || error.status === 404) return undefined
    throw error
  })
  if (trust && !recoveryPublicKey) throw new Error('V2 trust metadata requires --recovery-public-key')
  const {epoch, publicKey} = trust ? openTrustMetadata(trust, recoveryPublicKey) : {epoch: 0, publicKey: legacyPublicKey}
  const signed = await reader('catalog-v2.json', catalogLimit)
  const payload = verifyEnvelope(signed, publicKey, maxPayload, 'v2 catalog')
  const wrapped = JSON.parse(payload)
  const catalog = validateCatalogV2(wrapped)
  if (wrapped.signingEpoch !== epoch) throw new Error('Catalog signing epoch does not match trust metadata')
  checkExpiry(catalog, now, allowExpired)
  const index = await reader('index-v2.json', maxPayload)
  if (!index.equals(payload)) throw new Error('V2 website index differs from signed catalog')
  return {catalog, epoch, publicKey}
}

function checkExpiry(catalog, now, allowExpired) {
  if (!allowExpired && catalog.expiresAt <= now) throw new Error('The plugin catalog has expired')
}

async function verifyCatalogFiles(reader, catalog) {
  for (const plugin of catalog.plugins) {
    for (const release of plugin.releases) {
      const location = getPackagePath(plugin, release)
      const bytes = await reader(location, packageLimit)
      if (bytes.length !== release.size || sha256(bytes) !== release.sha256) throw new Error(`Package integrity check failed: ${location}`)
      validatePackageForRelease(JSON.parse(bytes), plugin, release)
    }
    for (const path of getAssetPaths(plugin)) validateImage(path, await reader(path, assetLimit))
  }
}

async function verifyCatalog(reader, legacyKey, now, {verifyV2 = false, recoveryPublicKey, allowExpiredLegacy = false} = {}) {
  const {catalog: legacy} = await verifyLegacyCatalog(reader, legacyKey, now, allowExpiredLegacy)
  await verifyCatalogFiles(reader, legacy)
  if (!verifyV2) return legacy
  const {catalog} = await verifyCatalogV2(reader, legacyKey, recoveryPublicKey, now)
  if (legacy.revision === catalog.revision) {
    if (!isDeepStrictEqual(legacy, catalog)) throw new Error('V2 catalog differs from the legacy catalog of the same revision')
  } else {
    checkPreviousCatalog(legacy, catalog)
    await verifyCatalogFiles(reader, catalog)
  }
  return catalog
}

function checkPreviousCatalog(previous, catalog) {
  if (catalog.revision <= previous.revision) throw new Error('Catalog revision must increase')
  const plugins = new Map(catalog.plugins.map(plugin => [plugin.id, plugin]))
  for (const plugin of previous.plugins) {
    const next = plugins.get(plugin.id)
    if (!next) throw new Error(`Published plugin cannot be removed: ${plugin.id}`)
    for (const release of plugin.releases) {
      const candidate = next.releases.find(item => item.version === release.version)
      if (!isDeepStrictEqual(candidate, release)) {
        throw new Error(`Published release cannot be replaced: ${plugin.id} ${release.version}`)
      }
    }
  }
  const revocations = new Set((catalog.revoked ?? []).map(item => `${item.id}/${item.version}`))
  for (const {id, version} of previous.revoked ?? []) {
    if (!revocations.has(`${id}/${version}`)) throw new Error(`Revocation cannot be removed: ${id} ${version}`)
  }
}

function directoryReader(directory) {
  return (path, limit) => readFileBounded(join(directory, path), limit)
}

function remoteReader(directory) {
  const base = new URL(directory.endsWith('/') ? directory : `${directory}/`)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Registry URL must be an HTTPS directory')
  }
  return async (path, limit) => {
    const url = new URL(path, base)
    const response = await fetch(url, {signal: AbortSignal.timeout(10000), redirect: 'error'})
    const size = response.headers.get('content-length')
    if (!response.ok || !response.body || (size && Number(size) > limit)) {
      const error = new Error(`Unable to read ${url}`)
      error.status = response.status
      throw error
    }
    const chunks = []
    let received = 0
    for await (const chunk of response.body) {
      received += chunk.length
      if (received > limit) throw new Error(`Response exceeds size limit: ${url}`)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, received)
  }
}

async function writeCatalog(target, content, key, verification) {
  await mkdir(dirname(target), {recursive: true})
  const temporary = await mkdtemp(join(dirname(target), '.plugin-registry-'))
  try {
    for (const [path, bytes] of content) {
      const destination = join(temporary, path)
      await mkdir(dirname(destination), {recursive: true})
      await writeFile(destination, bytes)
    }
    const verified = await verifyCatalog(directoryReader(temporary), key, secondsNow(), verification)
    await chmod(temporary, 0o755)
    await rename(temporary, target)
    return verified
  } finally {
    await rm(temporary, {recursive: true, force: true})
  }
}

async function checkPreviousPublication(reader, legacyPublicKey, recoveryPublicKey, catalog, epoch, publicKey, publishV2) {
  const now = secondsNow()
  const legacy = await verifyLegacyCatalog(reader, legacyPublicKey, now, true)
  await verifyCatalogFiles(reader, legacy.catalog)
  checkPreviousCatalog(legacy.catalog, catalog)
  const hasV2 = await reader('catalog-v2.json', catalogLimit).then(
    () => true,
    error => {
      if (error.code === 'ENOENT') return false
      throw error
    }
  )
  if (hasV2) {
    if (!publishV2) throw new Error('Continue an existing V2 publication with --publish-v2')
    const prior = await verifyCatalogV2(reader, legacyPublicKey, recoveryPublicKey, now, true)
    if (epoch < prior.epoch) throw new Error('Catalog signing epoch cannot decrease')
    if (epoch === prior.epoch && !sameKey(prior.publicKey, publicKey)) {
      throw new Error('Changing the publishing key requires a new signing epoch')
    }
    await verifyCatalogFiles(reader, prior.catalog)
    checkPreviousCatalog(prior.catalog, catalog)
  }
  return legacy
}

function sameKey(first, second) {
  return getPublicKeyBytes(first).equals(getPublicKeyBytes(second))
}

export async function buildCatalog({source = registryRoot, output, privateKey, revision, expiresAt, previous, firstRelease = false, publishV2 = false, trust, recoveryPublicKey, legacyPrivateKey, previousPublicKey, preserveLegacy = false}) {
  if (!output || !privateKey || !Number.isSafeInteger(revision) || !Number.isSafeInteger(expiresAt) || expiresAt <= secondsNow()) {
    throw new Error('Build requires --output, --private-key, --revision and a future --expires timestamp')
  }
  if (firstRelease === Boolean(previous) || (firstRelease && revision !== 1)) {
    throw new Error('Use --first-release at revision 1, or provide --previous with the active registry')
  }
  if (!publishV2 && (trust || recoveryPublicKey || legacyPrivateKey || previousPublicKey || preserveLegacy)) {
    throw new Error('Dual publication options require --publish-v2')
  }
  if (trust && !recoveryPublicKey) throw new Error('Trust metadata requires --recovery-public-key')
  if (preserveLegacy && (!previous || !previousPublicKey || !trust || legacyPrivateKey)) {
    throw new Error('Preserving the legacy catalog requires --previous, --previous-public-key and --trust without --legacy-private-key')
  }
  const target = resolve(output)
  try {
    await lstat(target)
    throw new Error(`Registry output already exists: ${target}`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  const {catalog, content} = await readRegistry(source, revision, expiresAt)
  const payload = jsonBytes(catalog)
  if (payload.length > maxPayload) throw new Error('The plugin catalog exceeds its size limit')
  const signer = await loadKey(privateKey, 'private')
  const publicKey = createPublicKey(signer)
  const legacySigner = preserveLegacy ? undefined : legacyPrivateKey ? await loadKey(legacyPrivateKey, 'private') : signer
  const legacyKey = previousPublicKey ? await loadKey(previousPublicKey, 'public') : createPublicKey(legacySigner)
  if (legacySigner && !sameKey(createPublicKey(legacySigner), legacyKey)) {
    throw new Error('Continuing legacy publication requires the original signing key or --preserve-legacy')
  }
  const root = recoveryPublicKey ? await loadKey(recoveryPublicKey, 'public') : undefined
  if (root && sameKey(root, legacyKey)) throw new Error('Legacy publishing and recovery keys must be distinct Ed25519 keys')
  const trustBytes = trust ? await readFileBounded(trust, trustLimit) : undefined
  const activation = trustBytes ? openTrustMetadata(trustBytes, root) : {epoch: 0, publicKey: legacyKey}
  if (!sameKey(activation.publicKey, publicKey)) {
    throw new Error('V2 signing key does not match the activated publishing key')
  }

  const readPrevious = previous ? directoryReader(previous) : undefined
  const legacy = readPrevious ? await checkPreviousPublication(readPrevious, legacyKey, root, catalog, activation.epoch, publicKey, publishV2) : undefined
  if (preserveLegacy) {
    content.set('index.json', legacy.index)
    content.set('catalog.json', legacy.signed)
    for (const plugin of legacy.catalog.plugins) {
      for (const path of getAssetPaths(plugin)) {
        if (!content.has(path)) content.set(path, await readPrevious(path, assetLimit))
      }
    }
  } else {
    content.set('index.json', payload)
    content.set('catalog.json', signEnvelope(payload, legacySigner, catalogLimit))
  }
  if (publishV2) {
    const wrapped = jsonBytes({
      schemaVersion: 2,
      signingEpoch: activation.epoch,
      revision,
      expiresAt,
      authors: catalog.authors,
      plugins: catalog.plugins.map(entry => ({hostApiVersion: 1, entry})),
      revoked: catalog.revoked
    })
    if (wrapped.length > maxPayload) throw new Error('The V2 plugin catalog exceeds its size limit')
    content.set('index-v2.json', wrapped)
    content.set('catalog-v2.json', signEnvelope(wrapped, signer, catalogLimit))
    if (trustBytes) content.set('trust.json', trustBytes)
  }
  return writeCatalog(target, content, legacyKey, {verifyV2: publishV2, recoveryPublicKey: root, allowExpiredLegacy: preserveLegacy})
}

export async function verifyDistribution({directory, url, publicKey, recoveryPublicKey, verifyV2 = false, allowExpiredLegacy = false, now = secondsNow()}) {
  if (Boolean(directory) === Boolean(url) || !publicKey) throw new Error('Verify requires --public-key and exactly one of --directory or --url')
  if (!verifyV2 && (recoveryPublicKey || allowExpiredLegacy)) throw new Error('Recovery verification options require --verify-v2')
  const reader = directory ? directoryReader(directory) : remoteReader(url)
  const root = recoveryPublicKey ? await loadKey(recoveryPublicKey, 'public') : undefined
  const legacyKey = await loadKey(publicKey, 'public')
  if (root && sameKey(root, legacyKey)) throw new Error('Legacy publishing and recovery keys must be distinct Ed25519 keys')
  return verifyCatalog(reader, legacyKey, now, {verifyV2, recoveryPublicKey: root, allowExpiredLegacy})
}

export async function createTrustMetadata({output, recoveryPrivateKey, publicKey, epoch}) {
  if (!output || !recoveryPrivateKey || !publicKey) throw new Error('Trust requires --output, --recovery-private-key, --public-key and --epoch')
  const [rootSigner, publishingKey] = await Promise.all([loadKey(recoveryPrivateKey, 'private'), loadKey(publicKey, 'public')])
  const rootKey = createPublicKey(rootSigner)
  if (sameKey(publishingKey, rootKey)) throw new Error('Publishing and recovery keys must be distinct Ed25519 keys')
  const trust = {schemaVersion: 1, epoch, publicKey: getPublicKeyBytes(publishingKey).toString('base64')}
  validateTrustMetadata(trust)
  const signed = signEnvelope(jsonBytes(trust), rootSigner, trustLimit)
  openTrustMetadata(signed, rootKey)
  await writeFile(output, signed, {flag: 'wx'})
  return trust
}

async function createKeyPair(directory) {
  if (!directory) throw new Error('Key generation requires --output for a new key directory')
  const {privateKey, publicKey} = generateKeyPairSync('ed25519')
  await mkdir(directory, {mode: 0o700})
  const publicPath = join(directory, 'public.pem')
  await writeFile(join(directory, 'private.pem'), privateKey.export({format: 'pem', type: 'pkcs8'}), {flag: 'wx', mode: 0o600})
  await writeFile(publicPath, publicKey.export({format: 'pem', type: 'spki'}), {flag: 'wx'})
  return publicPath
}

async function main([command, ...args]) {
  const {values} = parseArgs({
    args,
    options: {
      source: {type: 'string'},
      output: {type: 'string'},
      directory: {type: 'string'},
      url: {type: 'string'},
      revision: {type: 'string'},
      expires: {type: 'string'},
      previous: {type: 'string'},
      'first-release': {type: 'boolean'},
      'private-key': {type: 'string'},
      'public-key': {type: 'string'},
      'publish-v2': {type: 'boolean'},
      'verify-v2': {type: 'boolean'},
      trust: {type: 'string'},
      epoch: {type: 'string'},
      'recovery-private-key': {type: 'string'},
      'recovery-public-key': {type: 'string'},
      'legacy-private-key': {type: 'string'},
      'previous-public-key': {type: 'string'},
      'preserve-legacy': {type: 'boolean'},
      'allow-expired-legacy': {type: 'boolean'}
    }
  })
  if (command === 'keygen') {
    const publicPath = await createKeyPair(values.output)
    console.log(`Public key: ${publicPath}`)
    return
  }
  if (command === 'public-key') {
    if (!values['public-key']) throw new Error('Public-key requires --public-key')
    console.log(getPublicKeyBytes(await loadKey(values['public-key'], 'public')).toString('base64'))
    return
  }
  if (command === 'trust') {
    const trust = await createTrustMetadata({
      output: values.output,
      recoveryPrivateKey: values['recovery-private-key'],
      publicKey: values['public-key'],
      epoch: Number(values.epoch)
    })
    console.log(`Trust metadata: epoch ${trust.epoch}`)
    return
  }

  let catalog
  switch (command) {
    case 'validate':
      ;({catalog} = await readRegistry(values.source ?? registryRoot, 1, secondsNow() + 1))
      break
    case 'build':
      catalog = await buildCatalog({
        source: values.source,
        output: values.output,
        privateKey: values['private-key'],
        revision: Number(values.revision),
        expiresAt: Math.floor(Date.parse(values.expires) / 1000),
        previous: values.previous,
        firstRelease: values['first-release'],
        publishV2: values['publish-v2'],
        trust: values.trust,
        recoveryPublicKey: values['recovery-public-key'],
        legacyPrivateKey: values['legacy-private-key'],
        previousPublicKey: values['previous-public-key'],
        preserveLegacy: values['preserve-legacy']
      })
      break
    case 'verify':
      catalog = await verifyDistribution({
        directory: values.directory,
        url: values.url,
        publicKey: values['public-key'],
        recoveryPublicKey: values['recovery-public-key'],
        verifyV2: values['verify-v2'],
        allowExpiredLegacy: values['allow-expired-legacy']
      })
      break
    default:
      throw new Error('Use validate, build, verify, keygen, public-key, or trust')
  }
  console.log(`${command}: ${catalog.plugins.length} plugins, revision ${catalog.revision}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    if (error.cause) console.error(error.cause.message)
    process.exitCode = 1
  })
}
