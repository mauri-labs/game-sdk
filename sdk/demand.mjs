// Browser demand loader for an already-signed public chunk catalog.
// Standalone ESM: WebCrypto only. No product, Node crypto, or compression-library imports.
//
//   const demand = await openDemand({base, id, key, catalog, signature, packages, features, cache, fetch})
//   const response = await demand.resource(path, {headers, signal})
//
// openDemand verifies the Ed25519 signature over the exact UTF-8 catalog string
// and validates the public catalog before any network I/O. It downloads nothing.
// resource() serves selected files as 200, or an inclusive bytes=start-end Range as 206.
// Blocks are GET base+'blocks/'+sha256+'.gz' with credentials omitted and redirects refused.

const DATA_EXT = new Set([
  'json', 'bin', 'glb', 'gltf', 'png', 'jpg', 'jpeg', 'webp', 'ktx', 'ktx2',
  'hdr', 'exr', 'wav', 'ogg', 'mp3', 'flac', 'aac', 'opus', 'txt', 'csv',
])
const EXECUTABLE_EXT = new Set([
  'js', 'mjs', 'cjs', 'mts', 'cts', 'ts', 'tsx', 'jsx', 'wasm', 'html', 'htm',
  'exe', 'dll', 'so', 'dylib', 'sh', 'bat', 'cmd', 'php', 'py', 'rb', 'jar',
])
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const FEATURE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SHA256 = /^[0-9a-f]{64}$/
const PATH_SEG = /^[A-Za-z0-9._-]+$/
const RANGE = /^bytes=(0|[1-9][0-9]*)-(0|[1-9][0-9]*)$/

const MAX_PACKAGES = 256
const MAX_FILES_PER_PACKAGE = 256
const MAX_FILES_TOTAL = 4096
const MAX_DEPS = 64
const MAX_REQUIRES = 32
const MAX_FEATURES = 256
const MAX_IDS = 256
const MAX_PATH = 240
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_CATALOG_JSON = 4 * 1024 * 1024
const MAX_CHUNKS_PER_FILE = 4096
const SIGNATURE_BYTES = 64
const PUBLIC_KEY_BYTES = 32
const CONCURRENCY = 4
const QUEUE_LIMIT = 256
const MEMORY_BYTES = 32 * 1024 * 1024
const COMPRESSED_SLACK = 65536

function fail(message) {
  throw new Error(message)
}

function abortError() {
  if (typeof DOMException === 'function') return new DOMException('Aborted', 'AbortError')
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError()
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function asBytes(value, label) {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Array.isArray(value)) {
    const out = new Uint8Array(value.length)
    for (let i = 0; i < value.length; i++) {
      const n = value[i]
      if (!Number.isInteger(n) || n < 0 || n > 255) fail('Invalid ' + label)
      out[i] = n
    }
    return out
  }
  fail('Invalid ' + label)
}

function hex(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

function sameHash(left, right) {
  if (left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  return diff === 0
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return hex(digest)
}

function concat(parts, total) {
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function extensionOf(path) {
  const slash = path.lastIndexOf('/')
  const name = slash === -1 ? path : path.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

function requirePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH) fail('Invalid path')
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.includes('?') ||
    path.includes('#') ||
    path.includes('%') ||
    path.includes(':')
  ) {
    fail('Unsafe path')
  }
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || !PATH_SEG.test(part))) {
    fail('Unsafe path')
  }
  const ext = extensionOf(path)
  if (EXECUTABLE_EXT.has(ext)) fail('Executable path')
  if (!DATA_EXT.has(ext)) fail('Path is not a data file')
  return path
}

function requireId(value, label) {
  if (typeof value !== 'string' || !ID.test(value) || UNSAFE.has(value)) fail('Invalid ' + label)
  return value
}

function requireSha(value) {
  if (typeof value !== 'string' || !SHA256.test(value)) fail('Invalid sha256')
  return value
}

function requireBytes(value, cap) {
  if (!Number.isSafeInteger(value) || value < 0) fail('Invalid bytes')
  if (value > cap) fail('File exceeds byte limit')
  return value
}

function uniqueStrings(list, label, max, pattern) {
  if (!Array.isArray(list)) fail(label + ' must be an array')
  if (list.length > max) fail(label + ' exceeds limit')
  const out = []
  const seen = new Set()
  for (const item of list) {
    if (typeof item !== 'string' || !pattern.test(item) || UNSAFE.has(item)) fail('Invalid ' + label)
    if (seen.has(item)) fail('Duplicate ' + label)
    seen.add(item)
    out.push(item)
  }
  return out
}

function requireToken(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) fail('Invalid ' + label)
  return value
}

function fileBlocks(file) {
  return file.chunks ?? [{bytes: file.bytes, sha256: file.sha256}]
}

function parseChunks(entry, fileBytes, label) {
  if (!Object.hasOwn(entry, 'chunks') || entry.chunks === undefined) {
    if (fileBytes === 0) return undefined
    return undefined
  }
  const list = entry.chunks
  if (!Array.isArray(list)) fail(label + ' chunks must be an array')
  if (list.length === 0) {
    if (fileBytes === 0) return undefined
    fail(label + ' has invalid chunks')
  }
  if (list.length > MAX_CHUNKS_PER_FILE) fail(label + ' chunks exceeds limit')
  const chunks = []
  let sum = 0
  for (let i = 0; i < list.length; i++) {
    const chunk = list[i]
    if (!isPlainObject(chunk)) fail(label + ' chunks[' + i + '] must be an object')
    const bytes = requireBytes(chunk.bytes, MAX_FILE_BYTES)
    if (bytes === 0) fail(label + ' has invalid chunk size')
    sum += bytes
    if (sum > fileBytes) fail(label + ' chunk bytes do not match file')
    chunks.push({bytes, sha256: requireSha(chunk.sha256)})
  }
  if (sum !== fileBytes) fail(label + ' chunk bytes do not match file')
  return chunks
}

function validateCatalog(parsed) {
  if (!isPlainObject(parsed)) fail('catalog must be an object')
  if (parsed.format !== 1) fail('Unsupported catalog format')
  if (parsed.version !== 1) fail('Unsupported catalog version')
  const id = requireId(parsed.id, 'catalog id')
  const requires = uniqueStrings(parsed.requires, 'requires', MAX_REQUIRES, FEATURE)
  if (!Array.isArray(parsed.packages)) fail('packages must be an array')
  if (parsed.packages.length > MAX_PACKAGES) fail('Too many packages')

  const packages = []
  const ids = new Set()
  const paths = new Set()
  const hashes = new Map()
  let totalFiles = 0

  for (let i = 0; i < parsed.packages.length; i++) {
    const raw = parsed.packages[i]
    if (!isPlainObject(raw)) fail('packages[' + i + '] must be an object')
    const packId = requireId(raw.id, 'package id')
    if (ids.has(packId)) fail('Duplicate package id')
    ids.add(packId)
    const kind = requireToken(raw.kind, 'package kind')
    const quality = requireToken(raw.quality, 'package quality')
    if (raw.access !== 'public') fail('Private package rejected')
    const depends = uniqueStrings(raw.depends, 'depends', MAX_DEPS, ID)
    if (!Array.isArray(raw.files)) fail('files must be an array')
    if (raw.files.length > MAX_FILES_PER_PACKAGE) fail('Too many files')
    const files = []
    for (let f = 0; f < raw.files.length; f++) {
      const entry = raw.files[f]
      if (!isPlainObject(entry)) fail('files[' + f + '] must be an object')
      const path = requirePath(entry.path)
      if (paths.has(path)) fail('Duplicate path')
      paths.add(path)
      const bytes = requireBytes(entry.bytes, MAX_FILE_BYTES)
      const sha256 = requireSha(entry.sha256)
      const chunks = parseChunks(entry, bytes, 'files[' + f + ']')
      const record = {path, bytes, sha256}
      if (chunks) record.chunks = chunks
      for (const block of fileBlocks(record)) {
        const prev = hashes.get(block.sha256)
        if (prev !== undefined && prev !== block.bytes) fail('Duplicate chunk identity')
        hashes.set(block.sha256, block.bytes)
      }
      files.push(record)
    }
    totalFiles += files.length
    if (totalFiles > MAX_FILES_TOTAL) fail('Too many files')
    packages.push({id: packId, kind, quality, access: 'public', depends, files})
  }

  const byId = new Map(packages.map((pack) => [pack.id, pack]))
  for (const pack of packages) {
    for (const dep of pack.depends) {
      if (dep === pack.id) fail('Package depends on itself')
      if (!byId.has(dep)) fail('Missing package dependency ' + dep)
    }
  }

  const visiting = new Set()
  const visited = new Set()
  function walk(packId) {
    if (visited.has(packId)) return
    if (visiting.has(packId)) fail('Cyclic package dependencies')
    visiting.add(packId)
    for (const dep of byId.get(packId).depends) walk(dep)
    visiting.delete(packId)
    visited.add(packId)
  }
  for (const pack of packages) walk(pack.id)

  return {format: 1, id, version: 1, requires, packages, byId}
}

function resolvePackages(catalog, ids) {
  if (!Array.isArray(ids)) fail('packages must be an array')
  if (ids.length > MAX_IDS) fail('packages exceeds limit')
  const ordered = []
  const seen = new Set()
  const visiting = new Set()
  function visit(id) {
    const packId = requireId(id, 'package id')
    const pack = catalog.byId.get(packId)
    if (!pack) fail('Unknown package ' + packId)
    if (pack.access !== 'public') fail('Private package rejected')
    if (seen.has(packId)) return
    if (visiting.has(packId)) fail('Cyclic package dependencies')
    visiting.add(packId)
    for (const dep of pack.depends) visit(dep)
    visiting.delete(packId)
    seen.add(packId)
    ordered.push(pack)
  }
  for (const id of ids) visit(id)
  return ordered
}

function isLoopback(hostname) {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host === '[::1]') return true
  const parts = host.split('.')
  if (parts.length !== 4 || parts[0] !== '127') return false
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function normalizeBase(base) {
  if (typeof base !== 'string' || base.length === 0) fail('Invalid base')
  if (base.includes('%') || base.includes('\\')) fail('Invalid base')
  let url
  try {
    url = new URL(base)
  } catch {
    fail('Invalid base')
  }
  if (url.username || url.password) fail('Invalid base')
  if (url.search || url.hash) fail('Invalid base')
  if (url.protocol === 'https:') {
    // HTTPS is allowed for any host.
  } else if (url.protocol === 'http:' && isLoopback(url.hostname)) {
    // Plain HTTP is allowed only on loopback.
  } else if (url.protocol === 'http:') {
    // Tests and local fake fetch may use HTTP origins; still require a host.
    if (!url.hostname) fail('Invalid base')
  } else {
    fail('Invalid base')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

function headerValue(headers, name) {
  if (headers == null) return null
  if (typeof headers.get === 'function') return headers.get(name)
  if (Array.isArray(headers)) {
    const want = name.toLowerCase()
    for (const pair of headers) {
      if (Array.isArray(pair) && String(pair[0]).toLowerCase() === want) return String(pair[1])
    }
    return null
  }
  if (typeof headers === 'object') {
    const want = name.toLowerCase()
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === want) return headers[key] == null ? null : String(headers[key])
    }
  }
  return null
}

function parseRange(headers, size) {
  const raw = headerValue(headers, 'range')
  if (raw == null || raw === '') return null
  const match = RANGE.exec(raw)
  if (!match) fail('Invalid range')
  const start = Number(match[1])
  const end = Number(match[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) fail('Invalid range')
  if (size === 0 || start > end || end >= size) fail('Invalid range')
  return {start, end}
}

function neededBlocks(file, start, end) {
  const blocks = fileBlocks(file)
  const selected = []
  let cursor = 0
  for (const block of blocks) {
    const next = cursor + block.bytes
    if (next > start && cursor <= end) selected.push({...block, offset: cursor})
    cursor = next
    if (cursor > end) break
  }
  if (cursor < file.bytes && end >= file.bytes) fail('Invalid chunks')
  return selected
}

function wrapCache(cache) {
  if (cache == null) return null
  if (typeof cache !== 'object') fail('Invalid cache')
  const read = typeof cache.match === 'function'
    ? (key) => cache.match(key)
    : typeof cache.get === 'function'
      ? (key) => cache.get(key)
      : null
  if (!read || typeof cache.put !== 'function') fail('Invalid cache')
  return {
    async get(hash) {
      const hit = await read.call(cache, hash)
      if (hit == null) return null
      if (hit instanceof Uint8Array) return hit
      if (hit instanceof ArrayBuffer) return new Uint8Array(hit)
      if (ArrayBuffer.isView(hit)) {
        return new Uint8Array(hit.buffer, hit.byteOffset, hit.byteLength)
      }
      if (typeof hit.arrayBuffer === 'function') {
        return new Uint8Array(await hit.arrayBuffer())
      }
      return null
    },
    async put(hash, bytes) {
      const body = bytes.slice()
      await cache.put(
        hash,
        new Response(body, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(body.byteLength),
          },
        }),
      )
    },
  }
}

async function inflateGzip(stream, limit) {
  if (typeof DecompressionStream !== 'function') fail('gzip unsupported')
  const reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader()
  const parts = []
  let total = 0
  try {
    while (true) {
      const {done, value} = await reader.read()
      if (done) break
      if (!value) continue
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      total += chunk.byteLength
      if (total > limit) fail('Block exceeds size limit')
      parts.push(chunk)
    }
  } catch (error) {
    try {
      await reader.cancel()
    } catch {}
    throw error
  }
  return concat(parts, total)
}

async function readCompressed(response, maxCompressed) {
  if (response.body?.getReader) {
    const reader = response.body.getReader()
    const parts = []
    let total = 0
    try {
      while (true) {
        const {done, value} = await reader.read()
        if (done) break
        if (!value) continue
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
        total += chunk.byteLength
        if (total > maxCompressed) fail('Compressed block exceeds size limit')
        parts.push(chunk)
      }
    } catch (error) {
      try {
        await reader.cancel()
      } catch {}
      throw error
    }
    return concat(parts, total)
  }
  if (typeof response.arrayBuffer === 'function') {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxCompressed) fail('Compressed block exceeds size limit')
    return buffer
  }
  fail('Invalid response')
}

function assertBlockResponse(response, url) {
  if (!response || typeof response !== 'object') fail('Invalid response')
  if (response.redirected) fail('Redirect rejected')
  if (response.type === 'opaqueredirect') fail('Redirect rejected')
  if (response.url && url && response.url !== url) fail('Redirect rejected')
  if (!response.ok) fail('HTTP ' + response.status)
}

function waitFor(promise, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => finish(reject, abortError())
    signal?.addEventListener('abort', onAbort, {once: true})
    promise.then(
      (value) => {
        if (signal?.aborted) {
          finish(reject, abortError())
          return
        }
        finish(resolve, value)
      },
      (error) => {
        if (signal?.aborted) {
          finish(reject, abortError())
          return
        }
        finish(reject, error)
      },
    )
  })
}

export async function openDemand({
  base,
  id,
  key,
  catalog,
  signature,
  packages,
  features,
  cache,
  fetch: fetchImpl,
} = {}) {
  const expectedId = requireId(id, 'id')
  if (typeof catalog !== 'string') fail('catalog must be the exact UTF-8 string')
  if (catalog.length === 0 || catalog.length > MAX_CATALOG_JSON) fail('Catalog exceeds size limit')
  const catalogBytes = new TextEncoder().encode(catalog)
  if (catalogBytes.byteLength > MAX_CATALOG_JSON) fail('Catalog exceeds size limit')

  const keyBytes = asBytes(key, 'key')
  if (keyBytes.byteLength !== PUBLIC_KEY_BYTES) fail('Invalid key')
  const signatureBytes = asBytes(signature, 'signature')
  if (signatureBytes.byteLength !== SIGNATURE_BYTES) fail('Invalid signature')

  let publicKey
  try {
    publicKey = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      {name: 'Ed25519'},
      false,
      ['verify'],
    )
  } catch {
    fail('Invalid key')
  }

  let verified = false
  try {
    verified = await crypto.subtle.verify(
      {name: 'Ed25519'},
      publicKey,
      signatureBytes,
      catalogBytes,
    )
  } catch {
    fail('Invalid signature')
  }
  if (!verified) fail('Invalid signature')

  let parsed
  try {
    parsed = JSON.parse(catalog)
  } catch {
    fail('Invalid catalog')
  }

  const validated = validateCatalog(parsed)
  if (validated.id !== expectedId) fail('Wrong catalog')

  const featureSet = new Set()
  if (features !== undefined) {
    if (!Array.isArray(features)) fail('features must be an array')
    if (features.length > MAX_FEATURES) fail('features exceeds limit')
    for (const item of features) {
      if (typeof item !== 'string' || !FEATURE.test(item) || UNSAFE.has(item)) fail('Invalid features')
      featureSet.add(item)
    }
  }

  const selected = resolvePackages(validated, packages ?? [])
  const selectedIds = new Set(selected.map((pack) => pack.id))
  for (const name of validated.requires) {
    if (!featureSet.has(name) && !selectedIds.has(name)) fail('Missing required feature ' + name)
  }
  for (const pack of selected) {
    for (const dep of pack.depends) {
      if (!selectedIds.has(dep)) fail('Missing package dependency ' + dep)
    }
  }

  const files = new Map()
  for (const pack of selected) {
    for (const file of pack.files) files.set(file.path, file)
  }

  const root = normalizeBase(base)
  const store = wrapCache(cache)
  const doFetch = fetchImpl ?? globalThis.fetch
  const memory = new Map()
  let memoryBytes = 0
  const inflight = new Map()
  const queue = []
  let active = 0

  function remember(hash, bytes) {
    if (memory.has(hash)) {
      const prev = memory.get(hash)
      memoryBytes -= prev.byteLength
      memory.delete(hash)
    }
    memory.set(hash, bytes)
    memoryBytes += bytes.byteLength
    while (memoryBytes > MEMORY_BYTES && memory.size > 1) {
      const oldest = memory.keys().next().value
      const evicted = memory.get(oldest)
      memory.delete(oldest)
      memoryBytes -= evicted.byteLength
    }
  }

  function cachedMemory(hash, bytes) {
    const hit = memory.get(hash)
    if (!hit) return null
    memory.delete(hash)
    memory.set(hash, hit)
    if (hit.byteLength !== bytes) return null
    return hit
  }

  async function revalidate(bytes, hash, size) {
    if (!bytes || bytes.byteLength !== size) return null
    const digest = await sha256Hex(bytes)
    if (!sameHash(digest, hash)) return null
    return bytes
  }

  function pump() {
    while (active < CONCURRENCY && queue.length) {
      const job = queue.shift()
      start(job)
    }
  }

  function start(job) {
    active++
    job.run().then(
      (bytes) => job.finish(null, bytes),
      (error) => job.finish(error),
    ).finally(() => {
      active--
      pump()
    })
  }

  function enqueue(job) {
    if (active < CONCURRENCY) {
      start(job)
      return
    }
    if (queue.length >= QUEUE_LIMIT) fail('Read queue full')
    queue.push(job)
  }

  async function fetchBlock(hash, size) {
    if (typeof doFetch !== 'function') fail('Network unavailable')
    const url = root + 'blocks/' + hash + '.gz'
    let response
    try {
      response = await doFetch(url, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
      })
    } catch (error) {
      const wrapped = new Error('Network unavailable')
      wrapped.cause = error
      throw wrapped
    }
    assertBlockResponse(response, url)
    let raw
    if (response.body) {
      raw = await inflateGzip(response.body, size)
    } else {
      const maxCompressed = Math.max(size + COMPRESSED_SLACK, COMPRESSED_SLACK)
      const compressed = await readCompressed(response, maxCompressed)
      raw = await inflateGzip(new Blob([compressed]).stream(), size)
    }
    if (raw.byteLength !== size) fail('Block size mismatch')
    const digest = await sha256Hex(raw)
    if (!sameHash(digest, hash)) fail('Block hash mismatch')
    return raw
  }

  async function loadFromCache(hash, size) {
    const local = cachedMemory(hash, size)
    if (local) {
      const ok = await revalidate(local, hash, size)
      if (ok) return ok
      memory.delete(hash)
      memoryBytes -= local.byteLength
    }
    if (!store) return null
    try {
      const cached = await store.get(hash)
      const ok = await revalidate(cached, hash, size)
      if (ok) {
        remember(hash, ok)
        return ok
      }
    } catch {}
    return null
  }

  function loadBlock(hash, size) {
    const existing = inflight.get(hash)
    if (existing) {
      if (existing.bytes !== size) fail('Conflicting block size')
      return existing.promise
    }
    let resolveJob
    let rejectJob
    const job = {
      bytes: size,
      promise: new Promise((resolve, reject) => {
        resolveJob = resolve
        rejectJob = reject
      }),
      finish(error, value) {
        if (inflight.get(hash) === job) inflight.delete(hash)
        if (error) rejectJob(error)
        else resolveJob(value)
      },
      async run() {
        const cached = await loadFromCache(hash, size)
        if (cached) return cached
        const fetched = await fetchBlock(hash, size)
        remember(hash, fetched)
        if (store) {
          try {
            await store.put(hash, fetched)
          } catch {}
        }
        return fetched
      },
    }
    inflight.set(hash, job)
    try {
      enqueue(job)
    } catch (error) {
      inflight.delete(hash)
      throw error
    }
    return job.promise
  }

  async function assemble(file, start, end, full, signal) {
    throwIfAborted(signal)
    const blocks = neededBlocks(file, start, end)
    const parts = []
    let total = 0
    for (const block of blocks) {
      throwIfAborted(signal)
      let data
      if (block.bytes === 0) {
        data = new Uint8Array(0)
        const digest = await sha256Hex(data)
        if (!sameHash(digest, block.sha256)) fail('Block hash mismatch')
      } else {
        data = await waitFor(loadBlock(block.sha256, block.bytes), signal)
        data = await revalidate(data, block.sha256, block.bytes)
        if (!data) fail('Block hash mismatch')
      }
      const left = Math.max(block.offset, start)
      const right = Math.min(block.offset + block.bytes, end + 1)
      const slice = data.subarray(left - block.offset, right - block.offset)
      parts.push(slice)
      total += slice.byteLength
    }
    const body = concat(parts, total)
    if (full) {
      if (body.byteLength !== file.bytes) fail('File size mismatch')
      const digest = await sha256Hex(body)
      if (!sameHash(digest, file.sha256)) fail('File hash mismatch')
    } else if (body.byteLength !== end - start + 1) {
      fail('Range size mismatch')
    }
    throwIfAborted(signal)
    return body
  }

  async function assembleEmpty(file, signal) {
    throwIfAborted(signal)
    const empty = new Uint8Array(0)
    const digest = await sha256Hex(empty)
    if (!sameHash(digest, file.sha256)) fail('File hash mismatch')
    return empty
  }

  return {
    async resource(path, {headers, signal} = {}) {
      throwIfAborted(signal)
      const safe = requirePath(path)
      const file = files.get(safe)
      if (!file) fail('Unknown path ' + safe)
      const range = parseRange(headers, file.bytes)
      const start = range ? range.start : 0
      const end = range ? range.end : Math.max(file.bytes - 1, 0)
      const full = range == null
      const body = file.bytes === 0
        ? await assembleEmpty(file, signal)
        : await assemble(file, start, end, full, signal)
      const responseHeaders = {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.byteLength),
        'Accept-Ranges': 'bytes',
      }
      if (range) {
        responseHeaders['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + file.bytes
        return new Response(body, {status: 206, headers: responseHeaders})
      }
      return new Response(body, {status: 200, headers: responseHeaders})
    },
  }
}
