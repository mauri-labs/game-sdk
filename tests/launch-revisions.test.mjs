import test from 'node:test'
import assert from 'node:assert/strict'
import {validateLaunch} from '../sdk/launch.mjs'
import {createLaunchSession} from '../sdk/launch-session.mjs'
import {createEmbeddedSession} from '../sdk/embedded-session.mjs'

const DEVICE = {memory: 256_000_000, width: 1920, height: 1080}
const LIMITS = {memory: 64_000_000, width: 800, height: 600}

function clone(value) {
  return structuredClone(value)
}

function webRequest(extra = {}) {
  return {
    protocol: 1,
    gameId: 'fireflies',
    version: '1.0.0',
    entry: 'index.html',
    execution: 'web',
    format: 'html',
    features: ['graphics', 'vehicle.v1'],
    locale: 'en-US',
    limits: clone(LIMITS),
    size: 2048,
    profile: 'solo',
    ...extra,
  }
}

function nativeRequest(extra = {}) {
  return webRequest({
    entry: 'scene',
    execution: 'native',
    format: 'data-v1',
    ...extra,
  })
}

function matchRequest(extra = {}) {
  return nativeRequest({
    version: '2.0.0',
    features: ['graphics', 'match', 'vehicle.v2', 'world.v1'],
    profile: 'match',
    ...extra,
  })
}

function hostCapabilities(extra = {}) {
  return {
    gameId: 'fireflies',
    protocol: 1,
    formats: ['html', 'zip', 'data-v1'],
    features: ['graphics', 'audio', 'social', 'match', 'vehicle.v1'],
    executions: ['web', 'native'],
    entries: ['index.html', 'scene'],
    profiles: ['solo', 'social', 'match'],
    maxSize: 10_000_000,
    device: clone(DEVICE),
    versions: ['1.0.0'],
    ...extra,
  }
}

function oldHostCapabilities(extra = {}) {
  return hostCapabilities({
    features: ['graphics', 'audio', 'vehicle.v1'],
    profiles: ['solo'],
    versions: ['1.0.0'],
    ...extra,
  })
}

function newHostCapabilities(extra = {}) {
  return hostCapabilities({
    features: [
      'graphics',
      'audio',
      'social',
      'match',
      'vehicle.v1',
      'vehicle.v2',
      'world.v1',
      'objectives.v1',
    ],
    versions: ['1.0.0', '2.0.0'],
    ...extra,
  })
}

function standaloneCapabilities(extra = {}) {
  return hostCapabilities({
    features: [
      'graphics',
      'audio',
      'social',
      'match',
      'vehicle.v1',
    ],
    versions: ['1.0.0'],
    standalone: true,
    ...extra,
  })
}

function standaloneMatchRequest(extra = {}) {
  return nativeRequest({
    version: '1.0.0',
    features: ['graphics', 'match', 'vehicle.v1'],
    profile: 'match',
    ...extra,
  })
}

function embeddedCapabilities(extra = {}) {
  return newHostCapabilities({
    standalone: false,
    ...extra,
  })
}

function requestFromLaunch(launch) {
  const request = {
    protocol: launch.protocol,
    gameId: launch.gameId,
    version: launch.version,
    entry: launch.entry,
    execution: launch.execution,
    format: launch.format,
    features: launch.features.slice(),
    locale: launch.locale,
    limits: {
      memory: launch.limits.memory,
      width: launch.limits.width,
      height: launch.limits.height,
    },
    size: launch.size,
    profile: launch.profile,
  }
  if (launch.invitationId) request.invitationId = launch.invitationId
  if (launch.returnId) request.returnId = launch.returnId
  return request
}

function createLocalCatalogue() {
  const previous = {
    version: '1.0.0',
    capabilities: oldHostCapabilities(),
  }
  const published = {
    version: '2.0.0',
    capabilities: newHostCapabilities(),
  }
  return {
    previous,
    published,
    current: previous,
    supported: ['1.0.0'],
    guests: new Set(['guest-allowed', 'guest-other']),
    standalone: standaloneCapabilities(),
    embedded: embeddedCapabilities(),
    publishNew() {
      this.current = this.published
      this.supported = ['1.0.0', '2.0.0']
      this.published.capabilities.versions = this.supported.slice()
      this.embedded.versions = this.supported.slice()
    },
    rollback() {
      this.current = this.previous
      this.supported = ['1.0.0']
      this.previous.capabilities.versions = this.supported.slice()
      this.embedded.versions = this.supported.slice()
      this.standalone.versions = this.supported.slice()
    },
    allow(guestId) {
      this.guests.add(guestId)
    },
    deny(guestId) {
      this.guests.delete(guestId)
    },
    capabilitiesFor(client) {
      if (client === 'standalone') return this.standalone
      if (client === 'embedded') return this.embedded
      return this.current.capabilities
    },
  }
}

function createHostAdapter(catalogue, guestId, client = 'portal') {
  const mounted = []
  const left = []
  const adapter = {
    mounted,
    left,
    async authorize(launch) {
      if (!catalogue.guests.has(guestId)) return {ok: false}
      const checked = validateLaunch(
        requestFromLaunch(launch),
        catalogue.capabilitiesFor(client),
      )
      return checked.ok ? {ok: true} : {ok: false}
    },
    async consent() {
      return {ok: true}
    },
    async prepare(launch) {
      return {id: 'prep-' + launch.version, launch}
    },
    async enter(launch, prepared) {
      const game = {id: 'game-' + mounted.length, launch, prepared}
      mounted.push(game)
      return game
    },
    async leave(game) {
      left.push(game)
    },
    async disposePrepared() {},
    async revalidate(launch) {
      if (!catalogue.guests.has(guestId)) return {ok: false}
      const checked = validateLaunch(
        requestFromLaunch(launch),
        catalogue.capabilitiesFor(client),
      )
      return checked.ok ? {ok: true} : {ok: false}
    },
    async restore() {},
  }
  return adapter
}

function liveMounted(adapter) {
  return adapter.mounted.filter((game) => !adapter.left.includes(game))
}

function failLaunch(result, reason) {
  assert.equal(result.ok, false)
  assert.equal(result.reason, reason)
  assert.equal(result.launch, undefined)
}

test('actual launch APIs gate the local catalogue without a simulated validator', () => {
  assert.equal(typeof validateLaunch, 'function')
  assert.equal(typeof createLaunchSession, 'function')
  const accepted = validateLaunch(webRequest(), oldHostCapabilities())
  assert.equal(accepted.ok, true)
  assert.equal(accepted.launch.version, '1.0.0')
  assert.equal(Object.isFrozen(accepted.launch), true)
})

test('old host rejects a new incompatible game capability and new host keeps the previous release', () => {
  const catalogue = createLocalCatalogue()
  catalogue.publishNew()

  failLaunch(
    validateLaunch(
      matchRequest(),
      oldHostCapabilities({
        versions: ['1.0.0', '2.0.0'],
        profiles: ['solo', 'match'],
        features: ['graphics', 'audio', 'match', 'vehicle.v1'],
      }),
    ),
    'feature',
  )
  failLaunch(
    validateLaunch(
      webRequest({features: ['graphics', 'vehicle.v2']}),
      oldHostCapabilities(),
    ),
    'feature',
  )

  const previous = validateLaunch(
    webRequest(),
    catalogue.published.capabilities,
  )
  assert.equal(previous.ok, true)
  assert.equal(previous.launch.version, '1.0.0')

  const next = validateLaunch(
    matchRequest(),
    catalogue.published.capabilities,
  )
  assert.equal(next.ok, true)
  assert.equal(next.launch.version, '2.0.0')
  assert.deepEqual(next.launch.features, [
    'graphics',
    'match',
    'vehicle.v2',
    'world.v1',
  ])
})

test('native service admits data-v1 simulation and rejects a web format mismatch', async () => {
  const catalogue = createLocalCatalogue()
  catalogue.publishNew()
  const caps = catalogue.published.capabilities

  const native = validateLaunch(
    nativeRequest({
      version: '2.0.0',
      features: ['vehicle.v2', 'world.v1'],
    }),
    caps,
  )
  assert.equal(native.ok, true)
  assert.equal(native.launch.execution, 'native')
  assert.equal(native.launch.format, 'data-v1')
  assert.equal(native.launch.entry, 'scene')

  failLaunch(
    validateLaunch(
      nativeRequest({
        version: '2.0.0',
        execution: 'web',
        features: ['vehicle.v2'],
      }),
      caps,
    ),
    'format',
  )
  failLaunch(
    validateLaunch(
      matchRequest({format: 'zip'}),
      caps,
    ),
    'format',
  )
  failLaunch(
    validateLaunch(
      nativeRequest({
        version: '1.0.0',
        features: ['vehicle.v1'],
      }),
      oldHostCapabilities({executions: ['web']}),
    ),
    'execution',
  )

  const adapter = createHostAdapter(catalogue, 'guest-allowed')
  const session = createLaunchSession(adapter)
  const started = await session.start(
    nativeRequest({
      version: '2.0.0',
      features: ['vehicle.v2', 'world.v1'],
    }),
    caps,
  )
  assert.equal(started.ok, true)
  assert.equal(started.launch.execution, 'native')
  assert.equal(started.launch.format, 'data-v1')
  assert.equal(Object.isFrozen(started.launch), true)
  assert.equal(liveMounted(adapter).length, 1)

  const mismatch = await session.start(
    nativeRequest({
      version: '2.0.0',
      execution: 'web',
      features: ['vehicle.v2'],
    }),
    caps,
  )
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.reason, 'format')
  assert.equal(liveMounted(adapter).length, 1)

  const finished = await session.finish(started.generation, {score: 6})
  assert.equal(finished.ok, true)
  assert.equal(liveMounted(adapter).length, 0)
})

test('match protocol and simulation require protocol 1 and compatible native features', async () => {
  const catalogue = createLocalCatalogue()
  catalogue.publishNew()
  const caps = catalogue.published.capabilities

  const accepted = validateLaunch(matchRequest(), caps)
  assert.equal(accepted.ok, true)
  assert.equal(accepted.launch.protocol, 1)
  assert.equal(accepted.launch.profile, 'match')

  failLaunch(validateLaunch(matchRequest({protocol: 0}), caps), 'protocol')
  failLaunch(validateLaunch(matchRequest({protocol: 2}), caps), 'protocol')
  failLaunch(
    validateLaunch(matchRequest(), {...caps, protocol: 0}),
    'protocol',
  )
  failLaunch(
    validateLaunch(
      matchRequest({features: ['graphics', 'vehicle.v2', 'world.v1']}),
      caps,
    ),
    'feature',
  )
  failLaunch(
    validateLaunch(
      matchRequest({features: ['graphics', 'match', 'vehicle.v2']}),
      oldHostCapabilities({
        profiles: ['solo', 'match'],
        features: ['graphics', 'match', 'vehicle.v1'],
        versions: ['1.0.0', '2.0.0'],
      }),
    ),
    'feature',
  )

  const adapter = createHostAdapter(catalogue, 'guest-allowed')
  const session = createLaunchSession(adapter)
  const started = await session.start(matchRequest(), caps)
  assert.equal(started.ok, true)
  assert.equal(started.launch.protocol, 1)
  assert.equal(started.launch.profile, 'match')
  assert.deepEqual(started.launch.features, [
    'graphics',
    'match',
    'vehicle.v2',
    'world.v1',
  ])
  assert.equal(liveMounted(adapter).length, 1)

  const oldProtocol = await session.start(matchRequest({protocol: 0}), caps)
  assert.equal(oldProtocol.ok, false)
  assert.equal(oldProtocol.reason, 'protocol')
  assert.equal(liveMounted(adapter).length, 1)

  const missingWorld = await session.start(
    matchRequest({features: ['graphics', 'match', 'vehicle.v2']}),
    oldHostCapabilities({
      profiles: ['solo', 'match'],
      features: ['graphics', 'match', 'vehicle.v1'],
      versions: ['1.0.0', '2.0.0'],
    }),
  )
  assert.equal(missingWorld.ok, false)
  assert.equal(missingWorld.reason, 'feature')
  assert.equal(liveMounted(adapter).length, 1)

  const finished = await session.finish(started.generation, {score: 7})
  assert.equal(finished.ok, true)
  assert.equal(liveMounted(adapter).length, 0)
})

test('explicit rollback restores the previous supported release and denies the withdrawn version', async () => {
  const catalogue = createLocalCatalogue()
  catalogue.publishNew()
  const adapter = createHostAdapter(catalogue, 'guest-allowed')
  const session = createLaunchSession(adapter)

  const published = await session.start(
    matchRequest(),
    catalogue.published.capabilities,
  )
  assert.equal(published.ok, true)
  assert.equal(published.launch.version, '2.0.0')
  assert.equal(liveMounted(adapter).length, 1)

  catalogue.rollback()
  const withdrawnFinish = await session.finish(published.generation, {score: 9})
  assert.equal(withdrawnFinish.ok, false)
  assert.equal(withdrawnFinish.reason, 'revalidate')
  assert.equal(withdrawnFinish.result, undefined)
  assert.equal(liveMounted(adapter).length, 0)

  failLaunch(
    validateLaunch(
      webRequest({version: '2.0.0'}),
      catalogue.current.capabilities,
    ),
    'version',
  )
  const withdrawn = await session.start(
    webRequest({version: '2.0.0'}),
    catalogue.current.capabilities,
  )
  assert.equal(withdrawn.ok, false)
  assert.equal(withdrawn.reason, 'version')
  assert.equal(liveMounted(adapter).length, 0)

  const restored = await session.start(
    webRequest(),
    catalogue.current.capabilities,
  )
  assert.equal(restored.ok, true)
  assert.equal(restored.launch.version, '1.0.0')
  const finished = await session.finish(restored.generation, {score: 3})
  assert.equal(finished.ok, true)
  assert.equal(liveMounted(adapter).length, 0)
})

test('server-side access denial blocks a previously allowed guest at start and return', async () => {
  const catalogue = createLocalCatalogue()
  const adapter = createHostAdapter(catalogue, 'guest-allowed')
  const session = createLaunchSession(adapter)

  const allowed = await session.start(
    webRequest(),
    catalogue.current.capabilities,
  )
  assert.equal(allowed.ok, true)
  const first = await session.finish(allowed.generation, {score: 1})
  assert.equal(first.ok, true)

  const replay = await session.start(
    webRequest(),
    catalogue.current.capabilities,
  )
  assert.equal(replay.ok, true)
  catalogue.deny('guest-allowed')

  const deniedFinish = await session.finish(replay.generation, {score: 2})
  assert.equal(deniedFinish.ok, false)
  assert.equal(deniedFinish.reason, 'revalidate')
  assert.equal(deniedFinish.result, undefined)
  assert.equal(liveMounted(adapter).length, 0)

  const deniedStart = await session.start(
    webRequest(),
    catalogue.current.capabilities,
  )
  assert.equal(deniedStart.ok, false)
  assert.equal(deniedStart.reason, 'unauthorized')
  assert.equal(liveMounted(adapter).length, 0)

  const otherAdapter = createHostAdapter(catalogue, 'guest-other')
  const otherSession = createLaunchSession(otherAdapter)
  const otherStart = await otherSession.start(
    webRequest(),
    catalogue.current.capabilities,
  )
  assert.equal(otherStart.ok, true)
  const otherFinish = await otherSession.finish(otherStart.generation, {score: 4})
  assert.equal(otherFinish.ok, true)
  assert.equal(liveMounted(otherAdapter).length, 0)

  catalogue.allow('guest-allowed')
  const restored = await session.start(
    webRequest(),
    catalogue.current.capabilities,
  )
  assert.equal(restored.ok, true)
  await session.cancel()
})

test('standalone and embedded clients keep independent capability sets', async () => {
  const catalogue = createLocalCatalogue()
  catalogue.publishNew()

  const standalone = catalogue.standalone
  const embedded = catalogue.embedded
  assert.notEqual(standalone, embedded)
  assert.notEqual(standalone.features, embedded.features)
  assert.notEqual(standalone.versions, embedded.versions)

  const solo = validateLaunch(webRequest(), standalone)
  assert.equal(solo.ok, true)
  failLaunch(validateLaunch(standaloneMatchRequest(), standalone), 'offline')
  failLaunch(
    validateLaunch(
      webRequest({
        profile: 'social',
        features: ['graphics', 'social'],
      }),
      standalone,
    ),
    'offline',
  )

  const standaloneFeatures = standalone.features.slice()
  const standaloneVersions = standalone.versions.slice()
  const embeddedFeatures = embedded.features.slice()
  const embeddedVersions = embedded.versions.slice()
  const embeddedMaxSize = embedded.maxSize
  const embeddedWidth = embedded.device.width
  standalone.features.push('objectives.v1')
  standalone.versions.push('9.9.9')
  standalone.maxSize = 1
  standalone.device.width = 1
  assert.deepEqual(embedded.features, embeddedFeatures)
  assert.deepEqual(embedded.versions, embeddedVersions)
  assert.equal(embedded.maxSize, embeddedMaxSize)
  assert.equal(embedded.device.width, embeddedWidth)
  assert.equal(embedded.standalone, false)
  assert.equal(standalone.standalone, true)
  standalone.features.splice(0, standalone.features.length, ...standaloneFeatures)
  standalone.versions.splice(0, standalone.versions.length, ...standaloneVersions)
  standalone.maxSize = 10_000_000
  standalone.device.width = DEVICE.width

  const embeddedMatch = validateLaunch(matchRequest(), embedded)
  assert.equal(embeddedMatch.ok, true)
  const embeddedOld = validateLaunch(webRequest(), embedded)
  assert.equal(embeddedOld.ok, true)
  const embeddedNew = validateLaunch(webRequest({version: '2.0.0'}), embedded)
  assert.equal(embeddedNew.ok, true)
  failLaunch(
    validateLaunch(webRequest({version: '2.0.0'}), standalone),
    'version',
  )

  const standaloneAdapter = createHostAdapter(
    catalogue,
    'guest-allowed',
    'standalone',
  )
  const embeddedAdapter = createHostAdapter(
    catalogue,
    'guest-allowed',
    'embedded',
  )
  const standaloneSession = createLaunchSession(standaloneAdapter)
  const embeddedSession = createLaunchSession(embeddedAdapter)

  const standaloneStart = await standaloneSession.start(
    webRequest(),
    standalone,
  )
  assert.equal(standaloneStart.ok, true)
  const embeddedStart = await embeddedSession.start(matchRequest(), embedded)
  assert.equal(embeddedStart.ok, true)
  assert.equal(liveMounted(standaloneAdapter).length, 1)
  assert.equal(liveMounted(embeddedAdapter).length, 1)

  const rejectedStandaloneMatch = await standaloneSession.start(
    standaloneMatchRequest(),
    standalone,
  )
  assert.equal(rejectedStandaloneMatch.ok, false)
  assert.equal(rejectedStandaloneMatch.reason, 'offline')
  assert.equal(liveMounted(standaloneAdapter).length, 1)

  const rejectedStandaloneNew = await standaloneSession.start(
    webRequest({version: '2.0.0'}),
    standalone,
  )
  assert.equal(rejectedStandaloneNew.ok, false)
  assert.equal(rejectedStandaloneNew.reason, 'version')
  assert.equal(liveMounted(standaloneAdapter).length, 1)
  assert.equal(liveMounted(embeddedAdapter).length, 1)

  const origin = 'https://games.example'
  const source = {id: 'embedded-frame'}
  const bridge = createEmbeddedSession({
    origins: [origin],
    source,
    session: 'embed_1',
  })
  assert.equal(bridge.accept({
    origin,
    source,
    data: JSON.stringify({
      version: 1,
      session: 'embed_1',
      seq: 1,
      type: 'ready',
    }),
  }).reason, 'consent')
  assert.equal(bridge.consent().ok, true)
  assert.equal(bridge.accept({
    origin,
    source,
    data: JSON.stringify({
      version: 1,
      session: 'embed_1',
      seq: 1,
      type: 'ready',
    }),
  }).ok, true)

  await standaloneSession.finish(standaloneStart.generation, {score: 1})
  await embeddedSession.finish(embeddedStart.generation, {score: 2})
  assert.equal(liveMounted(standaloneAdapter).length, 0)
  assert.equal(liveMounted(embeddedAdapter).length, 0)
})

test('local catalogue lifecycle publishes, denies incompatible play, rolls back and rechecks guest access', async () => {
  const catalogue = createLocalCatalogue()
  const adapter = createHostAdapter(catalogue, 'guest-allowed')
  const session = createLaunchSession(adapter)

  const initial = await session.start(
    webRequest(),
    catalogue.capabilitiesFor('portal'),
  )
  assert.equal(initial.ok, true)
  await session.finish(initial.generation, {score: 4})

  catalogue.publishNew()
  failLaunch(
    validateLaunch(matchRequest(), oldHostCapabilities({
      versions: ['1.0.0', '2.0.0'],
      profiles: ['solo', 'match'],
      features: ['graphics', 'audio', 'match', 'vehicle.v1'],
    })),
    'feature',
  )

  const nativeMatch = await session.start(
    matchRequest(),
    catalogue.capabilitiesFor('portal'),
  )
  assert.equal(nativeMatch.ok, true)
  assert.equal(nativeMatch.launch.execution, 'native')
  assert.equal(nativeMatch.launch.profile, 'match')
  await session.finish(nativeMatch.generation, {score: 8})

  const liveNew = await session.start(
    matchRequest(),
    catalogue.capabilitiesFor('portal'),
  )
  assert.equal(liveNew.ok, true)
  catalogue.rollback()
  const withdrawnReturn = await session.finish(liveNew.generation, {score: 6})
  assert.equal(withdrawnReturn.ok, false)
  assert.equal(withdrawnReturn.reason, 'revalidate')
  assert.equal(liveMounted(adapter).length, 0)

  const rolled = await session.start(
    webRequest(),
    catalogue.capabilitiesFor('portal'),
  )
  assert.equal(rolled.ok, true)
  assert.equal(rolled.launch.version, '1.0.0')

  catalogue.deny('guest-allowed')
  const denied = await session.finish(rolled.generation, {score: 5})
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'revalidate')
  assert.equal(liveMounted(adapter).length, 0)

  const standaloneDenied = validateLaunch(
    standaloneMatchRequest(),
    catalogue.standalone,
  )
  failLaunch(standaloneDenied, 'offline')
  const embeddedStillOpen = validateLaunch(
    webRequest(),
    catalogue.embedded,
  )
  assert.equal(embeddedStillOpen.ok, true)
})
