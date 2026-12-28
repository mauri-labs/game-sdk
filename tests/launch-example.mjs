import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {validateLaunch} from '../sdk/launch.mjs'
import {createLaunchSession} from '../sdk/launch-session.mjs'
import {createEmbeddedSession} from '../sdk/embedded-session.mjs'

const request = {
  protocol: 1,
  gameId: 'pebble-count',
  version: '1.0.0',
  entry: 'index.html',
  execution: 'web',
  format: 'html',
  features: ['graphics'],
  locale: 'en-US',
  limits: {memory: 32_000_000, width: 640, height: 480},
  size: 1024,
  profile: 'solo',
}

const capabilities = {
  gameId: 'pebble-count',
  protocol: 1,
  formats: ['html', 'data-v1'],
  features: ['graphics'],
  executions: ['web', 'native'],
  entries: ['index.html', 'scene'],
  profiles: ['solo'],
  maxSize: 1_000_000,
  device: {memory: 128_000_000, width: 1280, height: 720},
  versions: ['1.0.0'],
}

const content = {kind: 'counter', pebbles: 5}
const origin = 'https://games.example'
const lease = new AbortController()
const restored = []
let game
let onRestore

const session = createLaunchSession({
  authorize: () => ({
    ok: true,
    expiresAt: Date.now() + 30_000,
    revocation: lease.signal,
  }),
  consent: () => ({ok: true}),
  prepare: (launch, {signal}) => {
    signal.throwIfAborted()
    if (content.kind !== 'counter') return {ok: false}
    return {entry: launch.entry, pebbles: content.pebbles}
  },
  enter: (launch, prepared) => {
    const frame = {}
    const id = randomUUID()
    const bridge = createEmbeddedSession({origins: [origin], source: frame, session: id})
    bridge.consent()
    let seq = 0
    game = {
      bridge,
      send(type, extra = {}) {
        seq += 1
        const data = JSON.stringify({version: 1, session: id, seq, type, ...extra})
        return bridge.accept({origin, source: frame, data})
      },
      play: () => prepared.pebbles,
    }
    return game
  },
  leave: (mounted) => mounted.bridge.revoke(),
  disposePrepared: () => {},
  revalidate: (launch, result) =>
    !lease.signal.aborted &&
    validateLaunch(launch, capabilities).ok &&
    Number.isSafeInteger(result?.score),
  restore: ({reason}) => {
    restored.push(reason)
    onRestore?.(reason)
  },
})

const incompatible = await session.start({...request, features: ['webgpu']}, capabilities)
assert.deepEqual(incompatible, {ok: false, reason: 'feature'})

content.kind = 'unknown'
const rejected = await session.start(request, capabilities)
assert.deepEqual(rejected, {ok: false, reason: 'prepare'})
content.kind = 'counter'

const started = await session.start(request, capabilities)
assert.equal(started.ok, true)
assert.equal(game.send('ready').ok, true)
const scored = game.send('score', {score: game.play()})
assert.equal(scored.ok, true)
const finished = await session.finish(started.generation, {score: scored.message.score})
assert.deepEqual(finished.result, {score: 5})

const native = {...request, entry: 'scene', execution: 'native', format: 'data-v1'}
assert.equal(validateLaunch(native, capabilities).ok, true)

const again = await session.start(request, capabilities)
assert.equal(again.ok, true)
const revoked = new Promise((resolve) => (onRestore = resolve))
lease.abort()
assert.equal(await revoked, 'unauthorized')
assert.equal(game.send('pause').reason, 'revoked')
assert.equal((await session.finish(again.generation, {score: 1})).reason, 'inactive')

await session.dispose()
console.log(restored.join(', '))
