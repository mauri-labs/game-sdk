// Portable launch gate for a game host. Pure validation only: no DOM, no I/O.
const PROTOCOL = 1
const GAME_ID = /^[a-z][a-z0-9-]{0,63}$/
const VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/
const LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/
const TOKEN_ID = /^[A-Za-z0-9_-]{1,64}$/
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/
const FEATURES = new Set([
  'canvas',
  'phaser',
  'react',
  'wasm',
  'webgl',
  'webgpu',
  'audio',
  'graphics',
  'social',
  'match',
  'storage',
  'pointer',
  'touch',
  'vehicle.v1', 'vehicle.v2', 'world.v1', 'objectives.v1',
])
const FORMATS = new Set(['html', 'zip','data-v1'])
const EXECUTIONS = new Set(['native', 'web'])
const PROFILES = new Set(['solo', 'social', 'match'])
const REQUEST_KEYS = new Set([
  'protocol',
  'gameId',
  'version',
  'entry',
  'execution',
  'format',
  'features',
  'locale',
  'limits',
  'size',
  'profile',
  'invitationId',
  'returnId',
])
const CAPABILITY_KEYS = new Set([
  'gameId',
  'protocol',
  'formats',
  'features',
  'executions',
  'entries',
  'profiles',
  'maxSize',
  'device',
  'versions',
  'offline',
  'standalone',
])
const LIMIT_KEYS = new Set(['memory', 'width', 'height'])
const REQUEST_REQUIRED = [
  'protocol',
  'gameId',
  'version',
  'entry',
  'execution',
  'format',
  'features',
  'locale',
  'limits',
  'size',
  'profile',
]
const CAPABILITY_REQUIRED = [
  'gameId',
  'protocol',
  'formats',
  'features',
  'executions',
  'entries',
  'profiles',
  'maxSize',
  'device',
]
const MAX_LIST = 1024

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

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0
}

function isProtocol(value) {
  return Number.isSafeInteger(value)
}

function readList(list, {empty = false} = {}) {
  if (!Array.isArray(list)) return fail('malformed')
  const lengthDesc = Object.getOwnPropertyDescriptor(list, 'length')
  if (!lengthDesc || lengthDesc.get || lengthDesc.set) return fail('malformed')
  const length = lengthDesc.value
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_LIST)
    return fail('malformed')
  if (!empty && length === 0) return fail('malformed')
  for (const key of Reflect.ownKeys(list)) {
    if (key === 'length') continue
    if (typeof key !== 'string' || !ARRAY_INDEX.test(key)) return fail('malformed')
    if (Number(key) >= length) return fail('malformed')
  }
  const out = []
  for (let i = 0; i < length; i++) {
    const desc = Object.getOwnPropertyDescriptor(list, String(i))
    if (!desc || desc.get || desc.set || !desc.enumerable) return fail('malformed')
    out.push(desc.value)
  }
  return {ok: true, value: out}
}

function uniqueTokens(list, allow, unknownReason, {empty = false} = {}) {
  const parsed = readList(list, {empty})
  if (!parsed.ok) return parsed
  const seen = new Set()
  const out = []
  for (const item of parsed.value) {
    if (typeof item !== 'string') return fail('malformed')
    if (!allow.has(item)) return fail(unknownReason)
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return {ok: true, value: out}
}

function readVersions(list) {
  const parsed = readList(list)
  if (!parsed.ok) return parsed
  const out = []
  const seen = new Set()
  for (const version of parsed.value) {
    if (typeof version !== 'string' || !VERSION.test(version))
      return fail('malformed')
    if (seen.has(version)) continue
    seen.add(version)
    out.push(version)
  }
  return {ok: true, value: out}
}

function readLimits(value) {
  const parsed = readOwn(value, LIMIT_KEYS)
  if (!parsed.ok) return parsed
  const required = requireKeys(parsed.value, ['memory', 'width', 'height'])
  if (!required.ok) return required
  const limits = {
    memory: parsed.value.memory,
    width: parsed.value.width,
    height: parsed.value.height,
  }
  if (
    !isPositiveInt(limits.memory) ||
    !isPositiveInt(limits.width) ||
    !isPositiveInt(limits.height)
  )
    return fail('malformed')
  return {ok: true, value: limits}
}

function safeEntry(entry) {
  if (typeof entry !== 'string' || !entry || entry.length > 256)
    return fail('malformed')
  if (
    entry.includes('\0') ||
    entry.includes('\\') ||
    entry.includes('?') ||
    entry.includes('#') ||
    entry.includes(':') ||
    entry.includes('%') ||
    entry.includes('&') ||
    /[\s"'<>]/.test(entry) ||
    entry.startsWith('/') ||
    entry.endsWith('/')
  )
    return fail('traversal')
  const parts = entry.split('/')
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.startsWith('.') ||
        !PATH_SEGMENT.test(part),
    )
  )
    return fail('traversal')
  return {ok: true, value: entry}
}

function normalizeLocale(locale) {
  return locale
    .split('-')
    .map((part, index) => {
      if (index === 0) return part.toLowerCase()
      if (part.length === 2) return part.toUpperCase()
      if (part.length === 4)
        return part[0].toUpperCase() + part.slice(1).toLowerCase()
      return part
    })
    .join('-')
}

function freezeLaunch(launch) {
  Object.freeze(launch.features)
  Object.freeze(launch.limits)
  return Object.freeze(launch)
}

function validateLaunchUnsafe(request, capabilities) {
  const req = readOwn(request, REQUEST_KEYS)
  if (!req.ok) return req
  const caps = readOwn(capabilities, CAPABILITY_KEYS)
  if (!caps.ok) return caps

  const reqKeys = requireKeys(req.value, REQUEST_REQUIRED)
  if (!reqKeys.ok) return reqKeys
  const capKeys = requireKeys(caps.value, CAPABILITY_REQUIRED)
  if (!capKeys.ok) return capKeys

  if (!isProtocol(req.value.protocol) || !isProtocol(caps.value.protocol))
    return fail('malformed')
  if (req.value.protocol !== PROTOCOL || caps.value.protocol !== PROTOCOL)
    return fail('protocol')

  if (typeof req.value.gameId !== 'string' || !GAME_ID.test(req.value.gameId))
    return fail('malformed')
  if (req.value.gameId !== caps.value.gameId) return fail('capability')
  if (typeof req.value.version !== 'string' || !VERSION.test(req.value.version))
    return fail('malformed')
  if (typeof req.value.locale !== 'string' || !LOCALE.test(req.value.locale))
    return fail('malformed')
  if (!isPositiveInt(req.value.size) || !isPositiveInt(caps.value.maxSize))
    return fail('malformed')

  if (typeof req.value.execution !== 'string' || !EXECUTIONS.has(req.value.execution))
    return fail('unknown-token')
  if (typeof req.value.profile !== 'string' || !PROFILES.has(req.value.profile))
    return fail('unknown-token')
  if (typeof req.value.format !== 'string' || !FORMATS.has(req.value.format))
    return fail('unknown-token')

  const entry = safeEntry(req.value.entry)
  if (!entry.ok) return entry

  const features = uniqueTokens(req.value.features, FEATURES, 'unknown-token', {
    empty: true,
  })
  if (!features.ok) return features
  const hostFeatures = uniqueTokens(caps.value.features, FEATURES, 'unknown-token', {
    empty: true,
  })
  if (!hostFeatures.ok) return hostFeatures
  const formats = uniqueTokens(caps.value.formats, FORMATS, 'unknown-token')
  if (!formats.ok) return formats
  const executions = uniqueTokens(caps.value.executions, EXECUTIONS, 'unknown-token')
  if (!executions.ok) return executions
  const profiles = uniqueTokens(caps.value.profiles, PROFILES, 'unknown-token')
  if (!profiles.ok) return profiles

  const entries = readList(caps.value.entries)
  if (!entries.ok) return entries
  const allowedEntries = []
  for (const item of entries.value) {
    const allowed = safeEntry(item)
    if (!allowed.ok) return allowed.reason === 'malformed' ? allowed : fail('malformed')
    allowedEntries.push(allowed.value)
  }

  let versions
  if (Object.hasOwn(caps.value, 'versions')) {
    versions = readVersions(caps.value.versions)
    if (!versions.ok) return versions
  }

  for (const flag of ['offline', 'standalone']) {
    if (Object.hasOwn(caps.value, flag) && typeof caps.value[flag] !== 'boolean')
      return fail('malformed')
  }

  const limits = readLimits(req.value.limits)
  if (!limits.ok) return limits
  const device = readLimits(caps.value.device)
  if (!device.ok) return device

  if (Object.hasOwn(req.value, 'invitationId')) {
    if (typeof req.value.invitationId !== 'string' || !TOKEN_ID.test(req.value.invitationId))
      return fail('malformed')
  }
  if (Object.hasOwn(req.value, 'returnId')) {
    if (typeof req.value.returnId !== 'string' || !TOKEN_ID.test(req.value.returnId))
      return fail('malformed')
  }

  if (!formats.value.includes(req.value.format)) return fail('format')
  if (!allowedEntries.includes(entry.value)) return fail('entry')
  if (!executions.value.includes(req.value.execution)) return fail('execution')
  const native = req.value.execution === 'native'
  if (native !== (req.value.format === 'data-v1')) return fail('format')
  if (native && !GAME_ID.test(entry.value)) return fail('entry')
  if (!profiles.value.includes(req.value.profile)) return fail('capability')
  if (req.value.size > caps.value.maxSize) return fail('size')
  if (
    limits.value.memory > device.value.memory ||
    limits.value.width > device.value.width ||
    limits.value.height > device.value.height
  )
    return fail('limits')

  const hostFeatureSet = new Set(hostFeatures.value)
  for (const feature of features.value) {
    if (!hostFeatureSet.has(feature)) return fail('feature')
  }

  if (versions && !versions.value.includes(req.value.version))
    return fail('version')

  const isolated = caps.value.offline === true || caps.value.standalone === true
  if (isolated) {
    if (
      req.value.profile !== 'solo' ||
      features.value.includes('match') ||
      features.value.includes('social') ||
      Object.hasOwn(req.value, 'invitationId')
    )
      return fail('offline')
  }

  if (req.value.profile === 'solo' && (features.value.includes('social') || features.value.includes('match')))
    return fail('feature')
  if (req.value.profile === 'social' && features.value.includes('match'))
    return fail('feature')
  if (req.value.profile === 'match' && !features.value.includes('match'))
    return fail('feature')
  if (req.value.profile === 'social' && !features.value.includes('social'))
    return fail('feature')

  const launch = {
    protocol: PROTOCOL,
    gameId: req.value.gameId,
    version: req.value.version,
    entry: entry.value,
    execution: req.value.execution,
    format: req.value.format,
    features: features.value.slice(),
    locale: normalizeLocale(req.value.locale),
    limits: {
      memory: limits.value.memory,
      width: limits.value.width,
      height: limits.value.height,
    },
    size: req.value.size,
    profile: req.value.profile,
  }
  if (Object.hasOwn(req.value, 'invitationId'))
    launch.invitationId = req.value.invitationId
  if (Object.hasOwn(req.value, 'returnId')) launch.returnId = req.value.returnId

  return {ok: true, launch: freezeLaunch(launch)}
}

export function validateLaunch(request, capabilities) {
  try {
    return validateLaunchUnsafe(request, capabilities)
  } catch {
    return fail('malformed')
  }
}
