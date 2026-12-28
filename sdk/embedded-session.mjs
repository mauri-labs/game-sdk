// Portable host-side parser for an isolated HTML5 game bridge.
// Deny by default: no DOM, no account, no native capability.
const VERSION = 1
const DEFAULT_MAX_BYTES = 2048
const MAX_SCORE = 1_000_000_000
const MAX_ORIGINS = 64
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/
const TYPES = new Set(['ready', 'pause', 'close', 'score'])
const EVENT_KEYS = new Set(['origin', 'source', 'data'])
const EVENT_REQUIRED = ['origin', 'source', 'data']
const CONTEXT_KEYS = new Set([
  'origins',
  'origin',
  'source',
  'expectedSource',
  'version',
  'session',
  'seq',
  'maxBytes',
])
const CONTEXT_REQUIRED = ['origins', 'session', 'seq']
const MESSAGE_KEYS = new Set(['version', 'session', 'seq', 'type', 'score'])
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
const encoder = new TextEncoder()

function fail(reason) {
  return {ok: false, reason}
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function readOwn(value, allowed) {
  if (!isPlainObject(value)) return fail('malformed')
  const out = Object.create(null)
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return fail('malformed')
    if (!allowed.has(key)) return fail('unknown-field')
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || desc.get || desc.set || !desc.enumerable) return fail('malformed')
    out[key] = desc.value
  }
  return {ok: true, value: out}
}

function requireKeys(value, keys) {
  for (const key of keys) {
    if (!Object.hasOwn(value, key) || value[key] === undefined)
      return fail('malformed')
  }
  return {ok: true}
}

function isCanonicalHttpsOrigin(origin) {
  if (typeof origin !== 'string' || origin.length < 8 || origin.length > 256)
    return false
  if (!origin.startsWith('https://')) return false
  if (/[\s\\*<>"'@]/.test(origin)) return false
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.origin !== origin) return false
  if (url.username !== '' || url.password !== '') return false
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return false
  if (url.hostname === '' || url.host === '') return false
  return true
}

function readAllowlist(origins) {
  if (!Array.isArray(origins)) return fail('malformed')
  const lengthDesc = Object.getOwnPropertyDescriptor(origins, 'length')
  if (!lengthDesc || lengthDesc.get || lengthDesc.set) return fail('malformed')
  const length = lengthDesc.value
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_ORIGINS)
    return fail('malformed')
  for (const key of Reflect.ownKeys(origins)) {
    if (key === 'length') continue
    if (typeof key !== 'string' || !ARRAY_INDEX.test(key)) return fail('malformed')
    if (Number(key) >= length) return fail('malformed')
  }
  const out = []
  const seen = new Set()
  for (let i = 0; i < length; i++) {
    const desc = Object.getOwnPropertyDescriptor(origins, String(i))
    if (!desc || desc.get || desc.set || !desc.enumerable) return fail('malformed')
    if (!isCanonicalHttpsOrigin(desc.value)) return fail('origin')
    if (seen.has(desc.value)) return fail('origin')
    seen.add(desc.value)
    out.push(desc.value)
  }
  return {ok: true, value: out}
}

function hasUnpairedSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function tagOf(value) {
  return Object.prototype.toString.call(value)
}

function copyBytes(source, length) {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    const value = source[i]
    if (!Number.isInteger(value) || value < 0 || value > 255) return fail('raw')
    out[i] = value
  }
  return {ok: true, value: out}
}

function asBytes(data, maxBytes) {
  if (typeof data === 'string') {
    if (data.length > maxBytes) return fail('size')
    if (hasUnpairedSurrogate(data)) return fail('encoding')
    return {ok: true, value: encoder.encode(data)}
  }
  if (data == null || typeof data !== 'object') return fail('raw')
  const tag = tagOf(data)
  if (tag === '[object Uint8Array]') {
    if (tagOf(data.buffer) !== '[object ArrayBuffer]') return fail('raw')
    const length = data.byteLength
    if (!Number.isSafeInteger(length) || length < 0) return fail('raw')
    if (length > maxBytes) return fail('size')
    return copyBytes(data, length)
  }
  if (tag === '[object ArrayBuffer]') {
    const length = data.byteLength
    if (!Number.isSafeInteger(length) || length < 0) return fail('raw')
    if (length > maxBytes) return fail('size')
    return copyBytes(new Uint8Array(data), length)
  }
  return fail('raw')
}

function decodeRaw(bytes, maxBytes) {
  if (bytes.byteLength === 0) return fail('json')
  if (bytes.byteLength > maxBytes) return fail('size')
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  )
    return fail('encoding')
  let text
  try {
    text = decoder.decode(bytes)
  } catch {
    return fail('encoding')
  }
  if (hasUnpairedSurrogate(text)) return fail('encoding')
  return {ok: true, value: text}
}

function parseJsonObject(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return fail('json')
  }
  if (!isPlainObject(parsed)) return fail('json')
  return {ok: true, value: parsed}
}

function freezeMessage(message) {
  return Object.freeze(message)
}

function readMessage(parsed, expected) {
  const own = readOwn(parsed, MESSAGE_KEYS)
  if (!own.ok) return own
  const required = requireKeys(own.value, ['version', 'session', 'seq', 'type'])
  if (!required.ok) return required
  const type = own.value.type
  if (typeof type !== 'string' || !TYPES.has(type)) return fail('type')
  if (own.value.version !== expected.version) return fail('version')
  if (own.value.session !== expected.session) return fail('session')
  if (!Number.isSafeInteger(own.value.seq) || own.value.seq !== expected.seq + 1)
    return fail('seq')
  const message = {
    version: expected.version,
    session: expected.session,
    seq: own.value.seq,
    type,
  }
  if (type === 'score') {
    if (!Object.hasOwn(own.value, 'score')) return fail('score')
    const score = own.value.score
    if (!Number.isSafeInteger(score) || score < 0 || score > MAX_SCORE)
      return fail('score')
    message.score = score
  } else if (Object.hasOwn(own.value, 'score')) {
    return fail('unknown-field')
  }
  return {ok: true, message: freezeMessage(message)}
}

function parseEmbeddedMessageUnsafe(event, context) {
  const incoming = readOwn(event, EVENT_KEYS)
  if (!incoming.ok) return incoming
  const eventKeys = requireKeys(incoming.value, EVENT_REQUIRED)
  if (!eventKeys.ok) {
    if (incoming.value.origin === undefined) return fail('origin')
    if (incoming.value.source === undefined) return fail('source')
    return fail('raw')
  }
  const ctx = readOwn(context, CONTEXT_KEYS)
  if (!ctx.ok) return ctx
  const ctxKeys = requireKeys(ctx.value, CONTEXT_REQUIRED)
  if (!ctxKeys.ok) return ctxKeys

  const allowlist = readAllowlist(ctx.value.origins)
  if (!allowlist.ok) return allowlist

  const origin = incoming.value.origin
  if (!isCanonicalHttpsOrigin(origin) || !allowlist.value.includes(origin))
    return fail('origin')
  if (Object.hasOwn(ctx.value, 'origin') && ctx.value.origin !== origin)
    return fail('origin')

  const expectedSource = Object.hasOwn(ctx.value, 'expectedSource')
    ? ctx.value.expectedSource
    : ctx.value.source
  if (expectedSource == null || incoming.value.source == null)
    return fail('source')
  if (incoming.value.source !== expectedSource) return fail('source')

  const version = Object.hasOwn(ctx.value, 'version') ? ctx.value.version : VERSION
  if (version !== VERSION) return fail('version')
  if (typeof ctx.value.session !== 'string' || !SESSION_ID.test(ctx.value.session))
    return fail('session')
  if (!Number.isSafeInteger(ctx.value.seq) || ctx.value.seq < 0) return fail('seq')

  let maxBytes = DEFAULT_MAX_BYTES
  if (Object.hasOwn(ctx.value, 'maxBytes')) {
    if (
      !Number.isSafeInteger(ctx.value.maxBytes) ||
      ctx.value.maxBytes <= 0 ||
      ctx.value.maxBytes > DEFAULT_MAX_BYTES
    )
      return fail('size')
    maxBytes = ctx.value.maxBytes
  }

  const bytes = asBytes(incoming.value.data, maxBytes)
  if (!bytes.ok) return bytes
  const text = decodeRaw(bytes.value, maxBytes)
  if (!text.ok) return text
  const parsed = parseJsonObject(text.value)
  if (!parsed.ok) return parsed
  const result = readMessage(parsed.value, {
    version,
    session: ctx.value.session,
    seq: ctx.value.seq,
  })
  // Valid messages are flat and all values are scalars. JSON.parse drops
  // duplicate keys, including escape-equivalent spellings. Count separators
  // outside strings in the original bounded document before accepting it.
  if (result.ok) {
    let quoted=false, fields=0
    for (let i=0;i<text.value.length;i++) {
      const c=text.value[i]
      if (quoted && c==='\\') i++
      else if (c==='"') quoted=!quoted
      else if (!quoted && c===':') fields++
    }
    if (fields!==Object.keys(parsed.value).length) return fail('json')
  }
  return result
}

export function parseEmbeddedMessage(event, context) {
  try {
    return parseEmbeddedMessageUnsafe(event, context)
  } catch {
    return fail('malformed')
  }
}

function readSessionConfig(options) {
  const allowed = new Set([
    'origins',
    'source',
    'session',
    'version',
    'maxBytes',
    'onMessage',
  ])
  const parsed = readOwn(options, allowed)
  if (!parsed.ok) throw new TypeError('Invalid embedded session config')
  const required = requireKeys(parsed.value, ['origins', 'source', 'session'])
  if (!required.ok) throw new TypeError('Invalid embedded session config')
  const allowlist = readAllowlist(parsed.value.origins)
  if (!allowlist.ok || allowlist.value.length === 0)
    throw new TypeError('Invalid embedded session origins')
  if (parsed.value.source == null)
    throw new TypeError('Invalid embedded session source')
  if (
    typeof parsed.value.session !== 'string' ||
    !SESSION_ID.test(parsed.value.session)
  )
    throw new TypeError('Invalid embedded session id')
  const version = Object.hasOwn(parsed.value, 'version')
    ? parsed.value.version
    : VERSION
  if (version !== VERSION) throw new TypeError('Invalid embedded session version')
  let maxBytes = DEFAULT_MAX_BYTES
  if (Object.hasOwn(parsed.value, 'maxBytes')) {
    if (
      !Number.isSafeInteger(parsed.value.maxBytes) ||
      parsed.value.maxBytes <= 0 ||
      parsed.value.maxBytes > DEFAULT_MAX_BYTES
    )
      throw new TypeError('Invalid embedded session size')
    maxBytes = parsed.value.maxBytes
  }
  if (
    Object.hasOwn(parsed.value, 'onMessage') &&
    typeof parsed.value.onMessage !== 'function'
  )
    throw new TypeError('Invalid embedded session callback')
  return {
    origins: Object.freeze(allowlist.value.slice()),
    source: parsed.value.source,
    session: parsed.value.session,
    version,
    maxBytes,
    onMessage: parsed.value.onMessage,
  }
}

let nextGeneration = 0

export function createEmbeddedSession(options) {
  const config = readSessionConfig(options)
  const generation = ++nextGeneration
  let seq = 0
  let consented = false
  let revoked = false
  let closed = false

  function live() {
    return !closed && !revoked
  }

  function current(value) {
    return live() && consented && value === generation
  }

  function consent() {
    if (closed) return fail('closed')
    if (revoked) return fail('revoked')
    consented = true
    return {ok: true, generation}
  }

  function revoke() {
    if (closed) return fail('closed')
    revoked = true
    consented = false
    return {ok: true, generation}
  }

  function close() {
    closed = true
    consented = false
    return {ok: true, generation}
  }

  function accept(event) {
    if (closed) return fail('closed')
    if (revoked) return fail('revoked')
    if (!consented) return fail('consent')
    const parsed = parseEmbeddedMessage(event, {
      origins: config.origins,
      source: config.source,
      version: config.version,
      session: config.session,
      seq,
      maxBytes: config.maxBytes,
    })
    if (!parsed.ok) return parsed
    if (!live() || !consented) return fail(closed ? 'closed' : revoked ? 'revoked' : 'consent')
    seq = parsed.message.seq
    const meta = Object.freeze({generation, seq})
    if (typeof config.onMessage === 'function') {
      try {
        config.onMessage(parsed.message, meta)
      } catch {}
    }
    if (parsed.message.type === 'close') close()
    return {ok: true, message: parsed.message, generation, seq}
  }

  function callback(handler) {
    if (typeof handler !== 'function')
      throw new TypeError('Invalid embedded session callback')
    return function wrapped(message, meta) {
      if (!current(generation)) return
      if (!meta || meta.generation !== generation) return
      return handler(message, meta)
    }
  }

  return {
    get generation() {
      return generation
    },
    consent,
    revoke,
    close,
    accept,
    callback,
    current,
  }
}
