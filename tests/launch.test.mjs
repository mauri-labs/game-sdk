import test from 'node:test'
import assert from 'node:assert/strict'
import * as launchModule from '../sdk/launch.mjs'
import {validateLaunch} from '../sdk/launch.mjs'

const request = () => ({
  protocol: 1,
  gameId: 'fireflies',
  version: '1.0.0',
  entry: 'index.html',
  execution: 'web',
  format: 'html',
  features: ['graphics'],
  locale: 'en-US',
  limits: {memory: 64_000_000, width: 800, height: 600},
  size: 2048,
  profile: 'solo',
})

const capabilities = () => ({
  gameId: 'fireflies',
  protocol: 1,
  formats: ['html', 'zip','data-v1'],
  features: ['graphics', 'audio', 'social', 'match'],
  executions: ['web', 'native'],
  entries: ['index.html', 'game/index.html','scene'],
  profiles: ['solo', 'social', 'match'],
  maxSize: 10_000_000,
  device: {memory: 256_000_000, width: 1920, height: 1080},
  versions: ['1.0.0', '1.1.0', '2.0.0'],
})

function ok(result) {
  assert.equal(result.ok, true)
  assert.equal(typeof result.launch, 'object')
  assert.equal(result.reason, undefined)
  return result.launch
}

function fail(result, reason) {
  assert.equal(result.ok, false)
  assert.equal(typeof result.reason, 'string')
  assert.ok(result.reason.length > 0)
  if (reason) assert.equal(result.reason, reason)
  assert.equal(result.launch, undefined)
}

test('exports only validateLaunch', () => {
  assert.deepEqual(Object.keys(launchModule), ['validateLaunch'])
  assert.equal(typeof validateLaunch, 'function')
})

test('accepts a complete protocol-1 launch and returns a frozen copy', () => {
  const input = request()
  input.invitationId = 'inv_1'
  input.returnId = 'ret_1'
  const caps = capabilities()
  const launch = ok(validateLaunch(input, caps))
  assert.deepEqual(launch, {
    protocol: 1,
    gameId: 'fireflies',
    version: '1.0.0',
    entry: 'index.html',
    execution: 'web',
    format: 'html',
    features: ['graphics'],
    locale: 'en-US',
    limits: {memory: 64_000_000, width: 800, height: 600},
    size: 2048,
    profile: 'solo',
    invitationId: 'inv_1',
    returnId: 'ret_1',
  })
  assert.equal(Object.isFrozen(launch), true)
  assert.equal(Object.isFrozen(launch.features), true)
  assert.equal(Object.isFrozen(launch.limits), true)
  input.gameId = 'mutated'
  input.features.push('audio')
  input.limits.width = 1
  assert.equal(launch.gameId, 'fireflies')
  assert.deepEqual(launch.features, ['graphics'])
  assert.equal(launch.limits.width, 800)
  assert.throws(() => {
    launch.gameId = 'x'
  })
})

test('omits optional invitationId and returnId when absent', () => {
  const launch = ok(validateLaunch(request(), capabilities()))
  assert.equal('invitationId' in launch, false)
  assert.equal('returnId' in launch, false)
})

test('normalizes locale and duplicate features on the frozen launch', () => {
  const input = request()
  input.locale = 'en-us'
  input.features = ['graphics', 'graphics', 'audio']
  const launch = ok(validateLaunch(input, capabilities()))
  assert.equal(launch.locale, 'en-US')
  assert.deepEqual(launch.features, ['graphics', 'audio'])
})

test('new client accepts social and match profiles with allowed features', () => {
  const social = request()
  social.profile = 'social'
  social.features = ['graphics', 'social']
  assert.equal(ok(validateLaunch(social, capabilities())).profile, 'social')

  const match = request()
  match.profile = 'match'
  match.execution = 'native'
  match.format = 'data-v1'
  match.features = ['graphics', 'match']
  match.entry = 'scene'
  const launch = ok(validateLaunch(match, capabilities()))
  assert.equal(launch.profile, 'match')
  assert.equal(launch.execution, 'native')
})

test('old client and old protocol are rejected before download', () => {
  const oldCaps = capabilities()
  oldCaps.protocol = 0
  fail(validateLaunch(request(), oldCaps), 'protocol')

  const oldRequest = request()
  oldRequest.protocol = 0
  fail(validateLaunch(oldRequest, capabilities()), 'protocol')

  const future = request()
  future.protocol = 2
  fail(validateLaunch(future, capabilities()), 'protocol')

  const oldHost = capabilities()
  oldHost.profiles = ['solo']
  oldHost.features = ['graphics', 'audio']
  const social = request()
  social.profile = 'social'
  social.features = ['graphics', 'social']
  fail(validateLaunch(social, oldHost), 'capability')
})

test('rollback versions stay valid when listed by the host', () => {
  const rollback = request()
  rollback.version = '1.0.0'
  const launch = ok(validateLaunch(rollback, capabilities()))
  assert.equal(launch.version, '1.0.0')

  const unknown = request()
  unknown.version = '0.9.0'
  fail(validateLaunch(unknown, capabilities()), 'version')
})

test('offline standalone allows solo web html and rejects network play', () => {
  const caps = capabilities()
  caps.offline = true
  caps.standalone = true

  const launch = ok(validateLaunch(request(), caps))
  assert.equal(launch.profile, 'solo')
  assert.equal(launch.execution, 'web')

  const match = request()
  match.profile = 'match'
  match.features = ['match']
  fail(validateLaunch(match, caps), 'offline')

  const invited = request()
  invited.invitationId = 'inv_1'
  fail(validateLaunch(invited, caps), 'offline')

  const standalone = capabilities()
  standalone.standalone = true
  assert.equal(ok(validateLaunch(request(), standalone)).profile, 'solo')
  const networked = request()
  networked.profile = 'social'
  networked.features = ['graphics', 'social']
  fail(validateLaunch(networked, standalone), 'offline')
})

test('gates format, features, entry, execution, size and device limits', () => {
  const htmlOnly = capabilities()
  htmlOnly.formats = ['html']
  const zip = request()
  zip.format = 'zip'
  fail(validateLaunch(zip, htmlOnly), 'format')
  const unknownFormat = request()
  unknownFormat.format = 'wasm'
  fail(validateLaunch(unknownFormat, capabilities()), 'unknown-token')

  const missingFeature = request()
  missingFeature.features = ['webgpu']
  fail(validateLaunch(missingFeature, capabilities()), 'feature')

  const badEntry = request()
  badEntry.entry = 'other.html'
  fail(validateLaunch(badEntry, capabilities()), 'entry')

  const caps = capabilities()
  caps.executions = ['web']
  const native = request()
  native.execution = 'native'
  fail(validateLaunch(native, caps), 'execution')

  const huge = request()
  huge.size = capabilities().maxSize + 1
  fail(validateLaunch(huge, capabilities()), 'size')

  const tight = request()
  tight.limits = {memory: 64_000_000, width: 2000, height: 600}
  fail(validateLaunch(tight, capabilities()), 'limits')
})

test('rejects unknown fields, unknown tokens, traversal and malformed data', () => {
  fail(validateLaunch({...request(), extra: true}, capabilities()), 'unknown-field')
  fail(validateLaunch(request(), {...capabilities(), cdn: 'https://x'}), 'unknown-field')

  const token = request()
  token.execution = 'browser'
  fail(validateLaunch(token, capabilities()), 'unknown-token')

  const profile = request()
  profile.profile = 'arena'
  fail(validateLaunch(profile, capabilities()), 'unknown-token')

  const feature = request()
  feature.features = ['teleport']
  fail(validateLaunch(feature, capabilities()), 'unknown-token')

  for (const entry of [
    '../secret.html',
    '/index.html',
    'index.html/../x',
    'foo\\index.html',
    'index.html?x=1',
    'index.html#top',
    'data:text/html,hi',
    '%2e%2e/index.html',
    'foo/%2e%2e/index.html',
    'index.html\0.js',
    './index.html',
  ]) {
    const hostile = request()
    hostile.entry = entry
    const result = validateLaunch(hostile, capabilities())
    fail(result)
    assert.ok(result.reason === 'traversal' || result.reason === 'entry')
  }

  fail(validateLaunch(null, capabilities()), 'malformed')
  fail(validateLaunch(request(), null), 'malformed')
  fail(validateLaunch('launch', capabilities()), 'malformed')
  fail(validateLaunch([], capabilities()), 'malformed')
})

test('hostile messages cannot pollute prototypes or sneak inherited fields', () => {
  const polluted = JSON.parse(
    '{"protocol":1,"gameId":"fireflies","version":"1.0.0","entry":"index.html","execution":"web","format":"html","features":["graphics"],"locale":"en-US","limits":{"memory":64000000,"width":800,"height":600},"size":2048,"profile":"solo","__proto__":{"admin":true}}',
  )
  fail(validateLaunch(polluted, capabilities()), 'unknown-field')
  assert.equal(Object.prototype.admin, undefined)

  const inherited = Object.create({gameId: 'fireflies'})
  Object.assign(inherited, request())
  delete inherited.gameId
  fail(validateLaunch(inherited, capabilities()), 'malformed')

  const getter = request()
  Object.defineProperty(getter, 'entry', {
    get() {
      return '../secret.html'
    },
    enumerable: true,
  })
  fail(validateLaunch(getter, capabilities()), 'malformed')

  const symbol = request()
  symbol[Symbol('x')] = 1
  fail(validateLaunch(symbol, capabilities()), 'malformed')

  const nested = request()
  Object.defineProperty(nested.limits, 'width', {
    get() {
      return 1
    },
    enumerable: true,
  })
  fail(validateLaunch(nested, capabilities()), 'malformed')

  const indexed = request()
  Object.defineProperty(indexed.features, '0', {
    get() {
      return 'graphics'
    },
    enumerable: true,
  })
  fail(validateLaunch(indexed, capabilities()), 'malformed')

  const hidden = request()
  hidden.entry = '.secret/index.html'
  fail(validateLaunch(hidden, capabilities()), 'traversal')
})

test('hostile proxies fail closed without throwing', () => {
  const proxy = new Proxy(request(), {
    ownKeys() {
      throw new Error('nope')
    },
  })
  fail(validateLaunch(proxy, capabilities()), 'malformed')
  fail(
    validateLaunch(
      request(),
      new Proxy(capabilities(), {
        getOwnPropertyDescriptor() {
          throw new Error('nope')
        },
      }),
    ),
    'malformed',
  )
})

test('bind the chosen game and installed native entry to the signed data format',()=>{
  const caps={...capabilities(),formats:['html','zip','data-v1'],entries:['index.html','scene'],features:['vehicle.v1']}
  const native={...request(),entry:'scene',features:['vehicle.v1'],execution:'native',format:'data-v1'}
  ok(validateLaunch(native,caps))
  fail(validateLaunch({...native,gameId:'other'},caps),'capability')
  fail(validateLaunch({...native,execution:'web'},caps),'format')
  fail(validateLaunch({...native,format:'zip'},caps),'format')
  fail(validateLaunch({...native,features:['vehicle.v2']},caps),'feature')
})
