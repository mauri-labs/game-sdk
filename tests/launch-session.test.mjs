import {validateLaunch} from '../sdk/launch.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as sessionModule from '../sdk/launch-session.mjs'
import {createLaunchSession} from '../sdk/launch-session.mjs'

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

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return {promise, resolve, reject}
}

async function flush() {
  for (let i = 0; i < 32; i++) await Promise.resolve()
}

function createAdapter(hooks = {}) {
  const log = []
  const contexts = []
  const prepared = []
  const mounted = []
  const left = []
  const disposedPrepared = []
  const restored = []
  const adapter = {
    log,
    contexts,
    prepared,
    mounted,
    left,
    disposedPrepared,
    restored,
    async authorize(launch, context) {
      log.push('authorize')
      contexts.push({phase: 'authorize', launch, context})
      assert.equal(Object.hasOwn(launch, 'token'), false)
      assert.equal(context.token, undefined)
      assert.equal(arguments.length, 2)
      if (hooks.authorize) return hooks.authorize(launch, context)
      return {ok: true}
    },
    async consent(launch, context) {
      log.push('consent')
      contexts.push({phase: 'consent', launch, context})
      if (hooks.consent) return hooks.consent(launch, context)
      return {ok: true}
    },
    async prepare(launch, context) {
      log.push('prepare')
      contexts.push({phase: 'prepare', launch, context})
      if (hooks.prepare) return hooks.prepare(launch, context, prepared)
      const handle = {id: 'prep-' + prepared.length, launch}
      prepared.push(handle)
      return handle
    },
    async enter(launch, handle, context) {
      log.push('enter')
      contexts.push({phase: 'enter', launch, handle, context})
      if (hooks.enter) return hooks.enter(launch, handle, context, mounted)
      const game = {id: 'game-' + mounted.length, launch, handle}
      mounted.push(game)
      return game
    },
    async leave(game) {
      log.push('leave')
      left.push(game)
      if (hooks.leave) return hooks.leave(game)
    },
    async disposePrepared(handle) {
      log.push('disposePrepared')
      disposedPrepared.push(handle)
      if (hooks.disposePrepared) return hooks.disposePrepared(handle)
    },
    async revalidate(launch, result, context) {
      log.push('revalidate')
      contexts.push({phase: 'revalidate', launch, result, context})
      if (hooks.revalidate) return hooks.revalidate(launch, result, context)
      return {ok: true}
    },
    async restore(context) {
      log.push('restore')
      restored.push(context)
      if (hooks.restore) return hooks.restore(context)
    },
  }
  return adapter
}

function liveMounted(adapter) {
  return adapter.mounted.filter((game) => !adapter.left.includes(game))
}

test('exports only createLaunchSession', () => {
  assert.deepEqual(Object.keys(sessionModule), ['createLaunchSession'])
  assert.equal(typeof createLaunchSession, 'function')
})

test('happy path validates, authorizes without a main token, then consents, prepares, enters, finishes once and restores', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  const started = await session.start(request(), capabilities())
  assert.equal(started.ok, true)
  assert.equal(started.launch.gameId, 'fireflies')
  assert.equal(Object.isFrozen(started.launch), true)
  assert.equal(typeof started.generation, 'number')
  assert.deepEqual(adapter.log, ['authorize', 'consent', 'prepare', 'enter'])
  assert.equal(liveMounted(adapter).length, 1)
  for (const entry of adapter.contexts) {
    assert.equal(entry.context.signal instanceof AbortSignal, true)
    assert.equal(entry.context.generation, started.generation)
    assert.equal(entry.context.token, undefined)
  }

  const finished = await session.finish(started.generation,{score: 9})
  assert.equal(finished.ok, true)
  assert.deepEqual(finished.result, {score: 9})
  assert.deepEqual(adapter.log, [
    'authorize',
    'consent',
    'prepare',
    'enter',
    'revalidate',
    'leave',
    'disposePrepared',
    'restore',
  ])
  assert.equal(liveMounted(adapter).length, 0)
  assert.equal(adapter.restored.length, 1)

  const again = await session.finish(started.generation,{score: 10})
  assert.equal(again.ok, false)
  assert.equal(adapter.restored.length, 1)
  assert.equal(adapter.log.filter((step) => step === 'revalidate').length, 1)
})

test('validation failure never authorizes, downloads or restores', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  const bad = request()
  bad.protocol = 0
  const result = await session.start(bad, capabilities())
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'protocol')
  assert.deepEqual(adapter.log, [])
})

test('authorize, consent, prepare and enter failures restore and do not retry until start is called again', async () => {
  for (const [phase, reason, hook] of [
    ['authorize', 'unauthorized', {authorize: async () => ({ok: false})}],
    ['consent', 'consent', {consent: async () => ({ok: false})}],
    [
      'prepare',
      'prepare',
      {
        prepare: async () => {
          throw new Error('cdn')
        },
      },
    ],
    [
      'enter',
      'enter',
      {
        enter: async () => {
          throw new Error('mount')
        },
      },
    ],
  ]) {
    const adapter = createAdapter(hook)
    const session = createLaunchSession(adapter)
    const failed = await session.start(request(), capabilities())
    assert.equal(failed.ok, false, phase)
    assert.equal(failed.reason, reason, phase)
    assert.equal(adapter.log.includes('restore'), true, phase)
    assert.equal(adapter.log.filter((step) => step === phase).length, 1, phase)
    if (phase === 'authorize')
      assert.deepEqual(adapter.log, ['authorize', 'restore'])
    if (phase === 'consent')
      assert.deepEqual(adapter.log, ['authorize', 'consent', 'restore'])
    if (phase === 'prepare') {
      assert.equal(adapter.log.includes('enter'), false)
      assert.deepEqual(adapter.log.slice(0, 3), ['authorize', 'consent', 'prepare'])
    }
    if (phase === 'enter') {
      assert.equal(adapter.disposedPrepared.length, 1)
      assert.equal(liveMounted(adapter).length, 0)
    }

    const retried = await session.start(request(), capabilities())
    assert.equal(retried.ok, false, phase + ' retry')
    assert.equal(adapter.log.filter((step) => step === phase).length, 2, phase)
  }
})

test('cancel during each cancellable phase aborts the signal, restores once and ignores a late reply', async () => {
  for (const phase of ['authorize', 'consent', 'prepare', 'enter', 'revalidate']) {
    const hold = deferred()
    const adapter = createAdapter({
      [phase]: async (a, b, c) => {
        const context = phase === 'enter' ? c : phase === 'revalidate' ? c : b
        assert.equal(context.signal.aborted, false)
        return hold.promise
      },
    })
    const session = createLaunchSession(adapter)
    const pending =
      phase === 'revalidate'
        ? session.start(request(), capabilities()).then(started => session.finish(started.generation,{score: 1}))
        : session.start(request(), capabilities())
    await flush()
    const cancelled = await session.cancel()
    assert.equal(cancelled.ok, true, phase)
    const context = adapter.contexts.find((entry) => entry.phase === phase).context
    assert.equal(context.signal.aborted, true, phase)

    if (phase === 'prepare') hold.resolve({id: 'late-prep'})
    else if (phase === 'enter') hold.resolve({id: 'late-game'})
    else hold.resolve({ok: true})
    const settled = await pending
    assert.equal(settled.ok, false, phase)
    assert.equal(settled.reason, 'cancelled', phase)
    await flush()

    if (phase === 'prepare')
      assert.equal(
        adapter.disposedPrepared.some((handle) => handle.id === 'late-prep'),
        true,
      )
    if (phase === 'enter') {
      assert.equal(adapter.left.some((game) => game.id === 'late-game'), true)
      assert.equal(liveMounted(adapter).length, 0)
    }
    assert.equal(adapter.restored.length, 1, phase)
    assert.equal(liveMounted(adapter).length, 0, phase)
  }
})

test('second launch replaces the first, keeps one mounted game and drops the stale finish', async () => {
  const firstEnter = deferred()
  let enters = 0
  const adapter = createAdapter({
    enter: async (launch, handle, context, mounted) => {
      enters += 1
      if (enters === 1) return firstEnter.promise
      const game = {id: 'game-' + mounted.length, launch, handle, generation: context.generation}
      mounted.push(game)
      return game
    },
  })
  const session = createLaunchSession(adapter)
  const first = session.start(request(), capabilities())
  await flush()
  const invalid = request()
  invalid.protocol = 0
  const rejected = await session.start(invalid, capabilities())
  assert.equal(rejected.ok, false)
  assert.equal(rejected.reason, 'protocol')

  const validSecond = request()
  validSecond.version = '1.1.0'
  const started = await session.start(validSecond, capabilities())
  assert.equal(started.ok, true)
  assert.equal(started.launch.version, '1.1.0')
  assert.equal(started.generation > 0, true)
  firstEnter.resolve({id: 'late-first'})
  const firstResult = await first
  assert.equal(firstResult.ok, false)
  assert.equal(firstResult.reason, 'cancelled')
  await flush()
  assert.equal(adapter.left.some((game) => game.id === 'late-first'), true)
  assert.equal(liveMounted(adapter).length, 1)
  assert.equal(liveMounted(adapter)[0].launch.version, '1.1.0')

  const staleFinish = await session.finish(started.generation,{score: 1})
  assert.equal(staleFinish.ok, true)
  const duplicate = await session.finish(started.generation,{score: 2})
  assert.equal(duplicate.ok, false)
  assert.equal(adapter.restored.length, 1)
})

test('second launch after finish starts a fresh generation', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  const first = await session.start(request(), capabilities())
  await session.finish(first.generation,{score: 1})
  const next = request()
  next.version = '2.0.0'
  const second = await session.start(next, capabilities())
  assert.equal(second.ok, true)
  assert.notEqual(second.generation, first.generation)
  assert.equal(liveMounted(adapter).length, 1)
  await session.finish(second.generation,{score: 2})
  assert.equal(adapter.restored.length, 2)
})

test('failed return revalidation still leaves the game and restores, and a denied return does not keep the result', async () => {
  const adapter = createAdapter({
    revalidate: async () => ({ok: false}),
  })
  const session = createLaunchSession(adapter)
  const started = await session.start(request(), capabilities())
  const finished = await session.finish(started.generation,{score: 4})
  assert.equal(finished.ok, false)
  assert.equal(finished.reason, 'revalidate')
  assert.equal(finished.result, undefined)
  assert.equal(liveMounted(adapter).length, 0)
  assert.equal(adapter.restored.length, 1)
})

test('dispose aborts the active launch, leaves the game and rejects later calls', async () => {
  const hold = deferred()
  const adapter = createAdapter({
    prepare: async () => hold.promise,
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  await session.dispose()
  hold.resolve({id: 'late-dispose'})
  const started = await pending
  assert.equal(started.ok, false)
  await flush()
  assert.equal(
    adapter.disposedPrepared.some((handle) => handle.id === 'late-dispose'),
    true,
  )
  const after = await session.start(request(), capabilities())
  assert.equal(after.ok, false)
  assert.equal(after.reason, 'disposed')
  const cancelled = await session.cancel()
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.reason, 'disposed')
  const finished = await session.finish(0,{score: 1})
  assert.equal(finished.ok, false)
  assert.equal(finished.reason, 'disposed')
})

test('cancel while idle is a no-op and finish before enter is inactive', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  const idle = await session.cancel()
  assert.equal(idle.ok, true)
  assert.deepEqual(adapter.log, [])
  const early = await session.finish(0,{score: 1})
  assert.equal(early.ok, false)
  assert.equal(early.reason, 'inactive')
})

test('a later start does not restore over a replacement launch', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  await session.start(request(), capabilities())
  const next = request()
  next.version = '1.1.0'
  const second = await session.start(next, capabilities())
  assert.equal(second.ok, true)
  assert.equal(adapter.restored.length, 0)
  assert.equal(adapter.left.length, 1)
  assert.equal(liveMounted(adapter).length, 1)
  await session.cancel()
  assert.equal(adapter.restored.length, 1)
  assert.equal(liveMounted(adapter).length, 0)
})

test('an earlier scene cannot complete a second launch and missing access decisions fail closed', async () => {
  const adapter=createAdapter()
  const session=createLaunchSession(adapter)
  const a=await session.start(request(),capabilities())
  const b=await session.start(request(),capabilities())
  assert.equal((await session.finish(a.generation,{score:9})).ok,false)
  assert.equal(liveMounted(adapter).length,1)
  assert.equal((await session.finish(b.generation,{score:3})).ok,true)
  for(const key of ['authorize','consent','revalidate']){
    const gate=createLaunchSession(createAdapter({[key]:async()=>undefined}))
    const entered=await gate.start(request(),capabilities())
    if(key==='revalidate') assert.equal((await gate.finish(entered.generation,{})).ok,false)
    else assert.equal(entered.ok,false)
  }
})

test('a slow restore cannot clear a later launch',async()=>{
  const restore=deferred(), pending=deferred()
  const session=createLaunchSession(createAdapter({restore:async()=>{pending.resolve();await restore.promise}}))
  const first=await session.start(request(),capabilities())
  const done=session.finish(first.generation,{})
  await pending.promise
  const second=await session.start(request(),capabilities())
  restore.resolve()
  await done
  assert.equal((await session.finish(second.generation,{})).ok,true)
})

function expiredGrant(extra = {}) {
  return {ok: true, expiresAt: 1, ...extra}
}

function revokedGrant(extra = {}) {
  return {ok: true, revoked: true, ...extra}
}

test('expired or revoked authorize grants are rejected before consent or download', async () => {
  for (const grant of [expiredGrant(), revokedGrant(), {ok: true, expired: true}]) {
    const adapter = createAdapter({
      authorize: async () => grant,
    })
    const session = createLaunchSession(adapter)
    const started = await session.start(request(), capabilities())
    assert.equal(started.ok, false, JSON.stringify(grant))
    assert.equal(typeof started.reason, 'string')
    assert.equal(started.launch, undefined)
    assert.equal(adapter.log.includes('consent'), false, JSON.stringify(grant))
    assert.equal(adapter.log.includes('prepare'), false, JSON.stringify(grant))
    assert.equal(adapter.log.includes('enter'), false, JSON.stringify(grant))
    assert.equal(liveMounted(adapter).length, 0, JSON.stringify(grant))
  }
})

test('expiration or revocation across consent, prepare and enter is rejected', async () => {
  for (const phase of ['consent', 'prepare', 'enter']) {
    const grant = {ok: true, expiresAt: Date.now() + 60_000, revoked: false}
    const hold = deferred()
    const adapter = createAdapter({
      authorize: async () => grant,
      [phase]: async (launch, second, third, mounted) => {
        if (phase === 'enter') {
          const game = {id: 'late-' + phase, launch, handle: second}
          mounted.push(game)
          await hold.promise
          return game
        }
        await hold.promise
        if (phase === 'prepare') return {id: 'late-prep'}
        return {ok: true}
      },
    })
    const session = createLaunchSession(adapter)
    const pending = session.start(request(), capabilities())
    await flush()
    assert.equal(adapter.log.includes(phase), true, phase)

    grant.expiresAt = 1
    grant.revoked = true
    hold.resolve()
    const started = await pending
    await flush()

    assert.equal(started.ok, false, phase)
    assert.equal(started.launch, undefined, phase)
    assert.equal(liveMounted(adapter).length, 0, phase)
    if (phase === 'consent') {
      assert.equal(adapter.log.includes('prepare'), false, phase)
      assert.equal(adapter.log.includes('enter'), false, phase)
    }
    if (phase === 'prepare') {
      assert.equal(adapter.log.includes('enter'), false, phase)
      assert.equal(
        adapter.disposedPrepared.some((handle) => handle.id === 'late-prep'),
        true,
        phase,
      )
    }
    if (phase === 'enter') {
      assert.equal(adapter.left.some((game) => game.id === 'late-enter'), true, phase)
    }
  }
})

test('consent, prepare and revalidate decisions that are expired or revoked fail closed', async () => {
  const consentAdapter = createAdapter({
    consent: async () => expiredGrant(),
  })
  const consentSession = createLaunchSession(consentAdapter)
  const consented = await consentSession.start(request(), capabilities())
  assert.equal(consented.ok, false)
  assert.equal(consentAdapter.log.includes('prepare'), false)
  assert.equal(liveMounted(consentAdapter).length, 0)

  const prepareAdapter = createAdapter({
    prepare: async () => revokedGrant({id: 'revoked-prep'}),
  })
  const prepareSession = createLaunchSession(prepareAdapter)
  const prepared = await prepareSession.start(request(), capabilities())
  assert.equal(prepared.ok, false)
  assert.equal(prepareAdapter.log.includes('enter'), false)
  assert.equal(liveMounted(prepareAdapter).length, 0)

  const finishAdapter = createAdapter({
    revalidate: async () => expiredGrant({revoked: true}),
  })
  const finishSession = createLaunchSession(finishAdapter)
  const playing = await finishSession.start(request(), capabilities())
  assert.equal(playing.ok, true)
  const finished = await finishSession.finish(playing.generation, {score: 7})
  assert.equal(finished.ok, false)
  assert.equal(finished.result, undefined)
  assert.equal(liveMounted(finishAdapter).length, 0)
  assert.equal(finishAdapter.restored.length, 1)
})

test('overlapping starts keep one live generation and drop the stale launch', async () => {
  const firstAuthorize = deferred()
  let authorizes = 0
  const adapter = createAdapter({
    authorize: async () => {
      authorizes += 1
      if (authorizes === 1) return firstAuthorize.promise
      return {ok: true}
    },
  })
  const session = createLaunchSession(adapter)
  const first = session.start(request(), capabilities())
  await flush()
  const secondReq = request()
  secondReq.version = '1.1.0'
  const secondPending = session.start(secondReq, capabilities())
  firstAuthorize.resolve({ok: true})
  const [firstResult, secondResult] = await Promise.all([first, secondPending])
  await flush()

  assert.equal(firstResult.ok, false)
  assert.equal(firstResult.reason, 'cancelled')
  assert.equal(secondResult.ok, true)
  assert.equal(secondResult.launch.version, '1.1.0')
  assert.equal(liveMounted(adapter).length, 1)
  assert.equal(liveMounted(adapter)[0].launch.version, '1.1.0')

  const staleFinish = await session.finish(firstResult.generation ?? 1, {score: 1})
  assert.equal(staleFinish.ok, false)
  const currentFinish = await session.finish(secondResult.generation, {score: 2})
  assert.equal(currentFinish.ok, true)
  assert.equal(liveMounted(adapter).length, 0)
})

test('a second start during an in-flight first launch cancels the first and mounts once', async () => {
  const hold = deferred()
  let enters = 0
  const adapter = createAdapter({
    enter: async (launch, handle, context, mounted) => {
      enters += 1
      const game = {
        id: 'game-' + enters,
        launch,
        handle,
        generation: context.generation,
      }
      mounted.push(game)
      if (enters === 1) await hold.promise
      return game
    },
  })
  const session = createLaunchSession(adapter)
  const first = session.start(request(), capabilities())
  await flush()
  const next = request()
  next.version = '2.0.0'
  const second = session.start(next, capabilities())
  hold.resolve()
  const firstResult = await first
  const secondResult = await second
  await flush()

  assert.equal(firstResult.ok, false)
  assert.equal(firstResult.reason, 'cancelled')
  assert.equal(secondResult.ok, true)
  assert.equal(secondResult.launch.version, '2.0.0')
  assert.equal(adapter.left.some((game) => game.id === 'game-1'), true)
  assert.equal(liveMounted(adapter).length, 1)
  assert.equal(liveMounted(adapter)[0].launch.version, '2.0.0')
})

test('late cancellation after a delayed adapter reply disposes the stale mount', async () => {
  const hold = deferred()
  const adapter = createAdapter({
    enter: async (launch, handle, context, mounted) => {
      const game = {id: 'late-cancel', launch, handle, generation: context.generation}
      mounted.push(game)
      await hold.promise
      return game
    },
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  const cancelled = await session.cancel()
  assert.equal(cancelled.ok, true)
  hold.resolve()
  const started = await pending
  await flush()

  assert.equal(started.ok, false)
  assert.equal(started.reason, 'cancelled')
  assert.equal(adapter.left.some((game) => game.id === 'late-cancel'), true)
  assert.equal(liveMounted(adapter).length, 0)
  assert.equal(adapter.restored.length, 1)
  const finished = await session.finish(1, {score: 1})
  assert.equal(finished.ok, false)
})

test('cancel after a completed start tears down play and rejects a late finish', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  const started = await session.start(request(), capabilities())
  assert.equal(started.ok, true)
  const cancelled = await session.cancel()
  assert.equal(cancelled.ok, true)
  assert.equal(liveMounted(adapter).length, 0)
  assert.equal(adapter.restored.length, 1)
  const late = await session.finish(started.generation, {score: 3})
  assert.equal(late.ok, false)
  assert.equal(late.result, undefined)
  assert.equal(adapter.restored.length, 1)
})

test('untrusted caller inputs never authorize or mutate the frozen launch', async () => {
  const hostile = [
    {...request(), token: 'secret'},
    {...request(), expiresAt: 1},
    {...request(), revoked: true},
    {...request(), extra: true},
  ]
  for (const input of hostile) {
    const adapter = createAdapter()
    const session = createLaunchSession(adapter)
    const started = await session.start(input, capabilities())
    assert.equal(started.ok, false)
    assert.equal(started.reason, 'unknown-field')
    assert.deepEqual(adapter.log, [])
  }

  const polluted = JSON.parse(
    '{"protocol":1,"gameId":"fireflies","version":"1.0.0","entry":"index.html","execution":"web","format":"html","features":["graphics"],"locale":"en-US","limits":{"memory":64000000,"width":800,"height":600},"size":2048,"profile":"solo","__proto__":{"admin":true}}',
  )
  assert.equal(validateLaunch(polluted, capabilities()).reason, 'unknown-field')
  const pollutedAdapter = createAdapter()
  const pollutedStart = await createLaunchSession(pollutedAdapter).start(
    polluted,
    capabilities(),
  )
  assert.equal(pollutedStart.ok, false)
  assert.deepEqual(pollutedAdapter.log, [])
  assert.equal(Object.prototype.admin, undefined)

  const getterReq = request()
  Object.defineProperty(getterReq, 'entry', {
    get() {
      return '../secret.html'
    },
    enumerable: true,
  })
  const getterAdapter = createAdapter()
  const getterStart = await createLaunchSession(getterAdapter).start(
    getterReq,
    capabilities(),
  )
  assert.equal(getterStart.ok, false)
  assert.equal(getterStart.reason, 'malformed')
  assert.deepEqual(getterAdapter.log, [])

  const liveReq = request()
  const liveCaps = capabilities()
  const adapter = createAdapter({
    authorize: async (launch) => {
      liveReq.gameId = 'mutated'
      liveReq.features.push('audio')
      liveCaps.gameId = 'mutated'
      assert.equal(launch.gameId, 'fireflies')
      assert.deepEqual(launch.features, ['graphics'])
      assert.equal(Object.isFrozen(launch), true)
      return {ok: true}
    },
  })
  const session = createLaunchSession(adapter)
  const started = await session.start(liveReq, liveCaps)
  assert.equal(started.ok, true)
  assert.equal(started.launch.gameId, 'fireflies')

  const proxyAdapter = createAdapter()
  const proxyStart = await createLaunchSession(proxyAdapter).start(
    new Proxy(request(), {
      ownKeys() {
        throw new Error('nope')
      },
    }),
    capabilities(),
  )
  assert.equal(proxyStart.ok, false)
  assert.equal(proxyStart.reason, 'malformed')
  assert.deepEqual(proxyAdapter.log, [])
})

test('untrusted finish owners and results cannot complete another generation', async () => {
  const adapter = createAdapter()
  const session = createLaunchSession(adapter)
  const first = await session.start(request(), capabilities())
  const second = await session.start(request(), capabilities())
  assert.equal(second.ok, true)

  for (const owner of [first.generation, String(second.generation), second.generation + 1, null]) {
    const denied = await session.finish(owner, {score: 1, token: 'secret'})
    assert.equal(denied.ok, false)
    assert.equal(liveMounted(adapter).length, 1)
  }

  const finished = await session.finish(second.generation, {score: 4})
  assert.equal(finished.ok, true)
})

test('delayed leave during replacement cannot leave two live games after teardown settles', async () => {
  const leaveHold = deferred()
  const adapter = createAdapter({
    leave: async () => leaveHold.promise,
  })
  const session = createLaunchSession(adapter)
  const first = await session.start(request(), capabilities())
  assert.equal(first.ok, true)
  const cancelPending = session.cancel()
  await flush()
  const next = request()
  next.version = '1.1.0'
  const secondPending = session.start(next, capabilities())
  await flush()
  leaveHold.resolve()
  await cancelPending
  const second = await secondPending
  await flush()

  assert.equal(second.ok, true)
  assert.equal(liveMounted(adapter).length, 1)
  assert.equal(liveMounted(adapter)[0].launch.version, '1.1.0')
  await session.finish(second.generation, {score: 1})
  assert.equal(liveMounted(adapter).length, 0)
})

test('delayed restore after cancel cannot clear or finish a later generation', async () => {
  const restoreHold = deferred()
  const restoreStarted = deferred()
  const adapter = createAdapter({
    restore: async () => {
      restoreStarted.resolve()
      await restoreHold.promise
    },
  })
  const session = createLaunchSession(adapter)
  const first = await session.start(request(), capabilities())
  const cancelPending = session.cancel()
  await restoreStarted.promise
  const second = await session.start(request(), capabilities())
  restoreHold.resolve()
  await cancelPending
  await flush()

  assert.equal(second.ok, true)
  assert.notEqual(second.generation, first.generation)
  assert.equal(liveMounted(adapter).length, 1)
  const finished = await session.finish(second.generation, {score: 8})
  assert.equal(finished.ok, true)
  assert.equal(adapter.restored[0].generation, first.generation)
})

test('delayed disposePrepared still drops a late prepare after dispose', async () => {
  const prepareHold = deferred()
  const disposeHold = deferred()
  const adapter = createAdapter({
    prepare: async () => prepareHold.promise,
    disposePrepared: async () => disposeHold.promise,
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  const disposing = session.dispose()
  prepareHold.resolve({id: 'late-dispose-prep'})
  await flush()
  disposeHold.resolve()
  await disposing
  const started = await pending
  await flush()

  assert.equal(started.ok, false)
  assert.equal(
    adapter.disposedPrepared.some((handle) => handle.id === 'late-dispose-prep'),
    true,
  )
  assert.equal(liveMounted(adapter).length, 0)
  const after = await session.start(request(), capabilities())
  assert.equal(after.ok, false)
  assert.equal(after.reason, 'disposed')
})

test('dispose during delayed enter leaves the late game and ignores a later cancel', async () => {
  const enterHold = deferred()
  const leaveHold = deferred()
  const adapter = createAdapter({
    enter: async (launch, handle, context, mounted) => {
      const game = {id: 'late-dispose-enter', launch, handle}
      mounted.push(game)
      await enterHold.promise
      return game
    },
    leave: async () => leaveHold.promise,
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  const disposing = session.dispose()
  enterHold.resolve()
  await flush()
  leaveHold.resolve()
  await disposing
  const started = await pending
  await flush()

  assert.equal(started.ok, false)
  assert.equal(adapter.left.some((game) => game.id === 'late-dispose-enter'), true)
  assert.equal(liveMounted(adapter).length, 0)
  const cancelled = await session.cancel()
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.reason, 'disposed')
})

test('owner revocation releases the current game without waiting for input', async () => {
  const lease = new AbortController()
  const restored = deferred()
  const adapter = createAdapter({
    authorize: () => ({ok:true,revocation:lease.signal,expiresAt:Date.now()+10_000}),
    restore: context => restored.resolve(context),
  })
  const session = createLaunchSession(adapter)
  const started = await session.start(request(),capabilities())
  assert.ok(started.ok)
  lease.abort()
  assert.equal((await restored.promise).reason,'unauthorized')
  assert.equal(liveMounted(adapter).length,0)
  assert.equal((await session.finish(started.generation,{})).ok,false)
})

test('revocation during delayed enter keeps prepared in use, then leaves the late mount once', async () => {
  const lease = new AbortController()
  const enterHold = deferred()
  const adapter = createAdapter({
    authorize: () => ({ok: true, revocation: lease.signal, expiresAt: Date.now() + 10_000}),
    enter: async (launch, handle, context, mounted) => {
      const game = {id: 'late-revoke-enter', launch, handle}
      mounted.push(game)
      await enterHold.promise
      assert.equal(adapter.disposedPrepared.includes(handle), false)
      return game
    },
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  assert.equal(adapter.log.includes('enter'), true)
  lease.abort()
  await flush()
  assert.equal(adapter.disposedPrepared.length, 0)
  assert.equal(adapter.restored.length, 1)
  enterHold.resolve()
  const started = await pending
  await flush()
  assert.equal(started.ok, false)
  assert.equal(adapter.left.some((game) => game.id === 'late-revoke-enter'), true)
  assert.equal(liveMounted(adapter).length, 0)
  assert.equal(adapter.disposedPrepared.length, 1)
  assert.equal(adapter.restored.length, 1)
})

test('cancel during delayed enter keeps prepared in use until the late mount is left', async () => {
  const enterHold = deferred()
  const adapter = createAdapter({
    enter: async (launch, handle, context, mounted) => {
      const game = {id: 'late-cancel-enter', launch, handle}
      mounted.push(game)
      await enterHold.promise
      assert.equal(adapter.disposedPrepared.includes(handle), false)
      return game
    },
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  const cancelled = await session.cancel()
  assert.equal(cancelled.ok, true)
  assert.equal(adapter.disposedPrepared.length, 0)
  assert.equal(adapter.restored.length, 1)
  enterHold.resolve()
  const started = await pending
  await flush()
  assert.equal(started.ok, false)
  assert.equal(started.reason, 'cancelled')
  assert.equal(adapter.left.some((game) => game.id === 'late-cancel-enter'), true)
  assert.equal(liveMounted(adapter).length, 0)
  assert.equal(adapter.disposedPrepared.length, 1)
  assert.equal(adapter.restored.length, 1)
})

test('revocation during delayed prepare disposes the late handle and restores once', async () => {
  const lease = new AbortController()
  const prepareHold = deferred()
  const adapter = createAdapter({
    authorize: () => ({ok: true, revocation: lease.signal, expiresAt: Date.now() + 10_000}),
    prepare: async () => {
      await prepareHold.promise
      return {id: 'late-revoke-prep'}
    },
  })
  const session = createLaunchSession(adapter)
  const pending = session.start(request(), capabilities())
  await flush()
  lease.abort()
  await flush()
  assert.equal(adapter.log.includes('enter'), false)
  assert.equal(adapter.restored.length, 1)
  prepareHold.resolve()
  const started = await pending
  await flush()
  assert.equal(started.ok, false)
  assert.equal(adapter.log.includes('enter'), false)
  assert.equal(
    adapter.disposedPrepared.some((handle) => handle.id === 'late-revoke-prep'),
    true,
  )
  assert.equal(adapter.restored.length, 1)
})

test('overlapping replacement ignores a stale revocation after late enter', async () => {
  const firstLease = new AbortController()
  const firstEnter = deferred()
  let enters = 0
  let authorizes = 0
  const adapter = createAdapter({
    authorize: () => {
      authorizes += 1
      if (authorizes === 1)
        return {ok: true, revocation: firstLease.signal, expiresAt: Date.now() + 10_000}
      return {ok: true, expiresAt: Date.now() + 10_000}
    },
    enter: async (launch, handle, context, mounted) => {
      enters += 1
      const game = {
        id: 'game-' + enters,
        launch,
        handle,
        generation: context.generation,
      }
      mounted.push(game)
      if (enters === 1) {
        await firstEnter.promise
        assert.equal(adapter.disposedPrepared.includes(handle), false)
      }
      return game
    },
  })
  const session = createLaunchSession(adapter)
  const first = session.start(request(), capabilities())
  await flush()
  const next = request()
  next.version = '1.1.0'
  const secondPending = session.start(next, capabilities())
  firstEnter.resolve()
  const [firstResult, second] = await Promise.all([first, secondPending])
  await flush()
  assert.equal(firstResult.ok, false)
  assert.equal(second.ok, true)
  assert.equal(liveMounted(adapter).length, 1)
  assert.equal(liveMounted(adapter)[0].launch.version, '1.1.0')
  firstLease.abort()
  await flush()
  assert.equal(liveMounted(adapter).length, 1)
  assert.equal(liveMounted(adapter)[0].launch.version, '1.1.0')
  assert.equal(adapter.restored.length, 0)
  const finished = await session.finish(second.generation, {score: 1})
  assert.equal(finished.ok, true)
  assert.equal(adapter.restored.length, 1)
})
