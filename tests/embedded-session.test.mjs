import test from 'node:test'
import assert from 'node:assert/strict'
import * as embeddedModule from '../sdk/embedded-session.mjs'
import {
  createEmbeddedSession,
  parseEmbeddedMessage,
} from '../sdk/embedded-session.mjs'

const ORIGIN = 'https://games.example'
const SOURCE = {id: 'frame-1'}
const SESSION = 'sess_1'
const VERSION = 1

export const EMBEDDED_FIXTURE_CONTEXT = Object.freeze({
  origins: Object.freeze([ORIGIN]),
  origin: ORIGIN,
  source: SOURCE,
  expectedSource: SOURCE,
  version: VERSION,
  session: SESSION,
  seq: 0,
})

const context = (extra = {}) => ({
  ...EMBEDDED_FIXTURE_CONTEXT,
  origins: [ORIGIN],
  ...extra,
})

const payload = (extra = {}) => ({
  version: VERSION,
  session: SESSION,
  seq: 1,
  type: 'ready',
  ...extra,
})

const raw = (value) => JSON.stringify(value)

function utf8(value) {
  return new TextEncoder().encode(typeof value === 'string' ? value : raw(value))
}

function arrayBufferOf(value) {
  const bytes = utf8(value)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

function ok(result) {
  assert.equal(result.ok, true)
  assert.equal(typeof result.message, 'object')
  assert.equal(result.reason, undefined)
  return result.message
}

function fail(result, reason) {
  assert.equal(result.ok, false)
  assert.equal(typeof result.reason, 'string')
  assert.ok(result.reason.length > 0)
  if (reason) assert.equal(result.reason, reason)
  assert.equal(result.message, undefined)
}

function frame(extra = {}) {
  return {
    origin: ORIGIN,
    source: SOURCE,
    data: raw(payload()),
    ...extra,
  }
}

export const VALID_EMBEDDED_FIXTURES = [
  {
    name: 'ready string',
    event: frame(),
    message: {version: 1, session: SESSION, seq: 1, type: 'ready'},
  },
  {
    name: 'pause utf8 bytes',
    event: frame({data: utf8(payload({seq: 2, type: 'pause'}))}),
    message: {version: 1, session: SESSION, seq: 2, type: 'pause'},
    seq: 1,
  },
  {
    name: 'ready arraybuffer',
    event: frame({data: arrayBufferOf(payload())}),
    message: {version: 1, session: SESSION, seq: 1, type: 'ready'},
  },
  {
    name: 'score display integer',
    event: frame({data: raw(payload({seq: 3, type: 'score', score: 42}))}),
    message: {version: 1, session: SESSION, seq: 3, type: 'score', score: 42},
    seq: 2,
  },
  {
    name: 'close string',
    event: frame({data: raw(payload({seq: 4, type: 'close'}))}),
    message: {version: 1, session: SESSION, seq: 4, type: 'close'},
    seq: 3,
  },
  {
    name: 'score zero',
    event: frame({data: raw(payload({type: 'score', score: 0}))}),
    message: {version: 1, session: SESSION, seq: 1, type: 'score', score: 0},
  },
]

export const MALICIOUS_EMBEDDED_FIXTURES = [
  {name: 'http origin', event: frame({origin: 'http://games.example'}), reason: 'origin'},
  {name: 'null origin', event: frame({origin: 'null'}), reason: 'origin'},
  {name: 'wildcard origin', event: frame({origin: 'https://*.example'}), reason: 'origin'},
  {name: 'origin with path', event: frame({origin: 'https://games.example/'}), reason: 'origin'},
  {name: 'origin with port mismatch', event: frame({origin: 'https://games.example:444'}), reason: 'origin'},
  {name: 'origin with credentials', event: frame({origin: 'https://user:pass@games.example'}), reason: 'origin'},
  {name: 'foreign https origin', event: frame({origin: 'https://evil.example'}), reason: 'origin'},
  {name: 'file origin', event: frame({origin: 'file://'}), reason: 'origin'},
  {name: 'missing origin', event: frame({origin: undefined}), reason: 'origin'},
  {name: 'wrong source', event: frame({source: {id: 'other'}}), reason: 'source'},
  {name: 'null source', event: frame({source: null}), reason: 'source'},
  {name: 'missing source', event: frame({source: undefined}), reason: 'source'},
  {name: 'parsed object payload', event: frame({data: payload()}), reason: 'raw'},
  {name: 'array payload', event: frame({data: raw([payload()])}), reason: 'json'},
  {name: 'trailing json', event: frame({data: raw(payload()) + 'true'}), reason: 'json'},
  {name: 'json comment', event: frame({data: '{"version":1,"session":"sess_1","seq":1,"type":"ready"/*x*/}'}), reason: 'json'},
  {
    name: 'prototype pollution',
    event: frame({
      data: '{"version":1,"session":"sess_1","seq":1,"type":"ready","__proto__":{"admin":true}}',
    }),
    reason: 'unknown-field',
  },
  {
    name: 'constructor field',
    event: frame({
      data: '{"version":1,"session":"sess_1","seq":1,"type":"ready","constructor":{"prototype":{"admin":true}}}',
    }),
    reason: 'unknown-field',
  },
  {name: 'unknown field', event: frame({data: raw(payload({token: 'secret'}))}), reason: 'unknown-field'},
  {name: 'account capability', event: frame({data: raw(payload({type: 'login'}))}), reason: 'type'},
  {name: 'native capability', event: frame({data: raw(payload({type: 'native'}))}), reason: 'type'},
  {name: 'purchase capability', event: frame({data: raw(payload({type: 'purchase'}))}), reason: 'type'},
  {name: 'string version', event: frame({data: raw(payload({version: '1'}))}), reason: 'version'},
  {name: 'old version', event: frame({data: raw(payload({version: 0}))}), reason: 'version'},
  {name: 'future version', event: frame({data: raw(payload({version: 2}))}), reason: 'version'},
  {name: 'wrong session', event: frame({data: raw(payload({session: 'other'}))}), reason: 'session'},
  {name: 'replay seq', event: frame({data: raw(payload({seq: 1}))}), reason: 'seq', seq: 1},
  {name: 'skipped seq', event: frame({data: raw(payload({seq: 3}))}), reason: 'seq', seq: 1},
  {name: 'zero seq', event: frame({data: raw(payload({seq: 0}))}), reason: 'seq'},
  {name: 'negative seq', event: frame({data: raw(payload({seq: -1}))}), reason: 'seq'},
  {name: 'float seq', event: frame({data: raw(payload({seq: 1.5}))}), reason: 'seq'},
  {name: 'string seq', event: frame({data: raw(payload({seq: '1'}))}), reason: 'seq'},
  {name: 'score string', event: frame({data: raw(payload({type: 'score', score: '42'}))}), reason: 'score'},
  {name: 'score negative', event: frame({data: raw(payload({type: 'score', score: -1}))}), reason: 'score'},
  {name: 'score float', event: frame({data: raw(payload({type: 'score', score: 1.5}))}), reason: 'score'},
  {name: 'score missing', event: frame({data: raw(payload({type: 'score'}))}), reason: 'score'},
  {name: 'score on ready', event: frame({data: raw(payload({score: 9}))}), reason: 'unknown-field'},
  {name: 'empty data', event: frame({data: ''}), reason: 'json'},
  {name: 'null data', event: frame({data: null}), reason: 'raw'},
  {name: 'typed array payload', event: frame({data: new Uint16Array([1, 2, 3])}), reason: 'raw'},
  {
    name: 'oversized',
    event: frame({data: raw(payload()) + ' '.repeat(4096)}),
    reason: 'size',
  },
  {
    name: 'invalid utf8',
    event: frame({data: Uint8Array.of(0xff, 0xfe, 0xfd)}),
    reason: 'encoding',
  },
  {
    name: 'utf8 bom',
    event: frame({
      data: Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8(payload())]),
    }),
    reason: 'encoding',
  },
  {
    name: 'unpaired surrogate',
    event: frame({data: '{"version":1,"session":"sess_1","seq":1,"type":"ready","x":"\uD800"}'}),
    reason: 'encoding',
  },
]

export function parseEmbeddedFixture(fixture, parse = parseEmbeddedMessage) {
  return parse(
    fixture.event,
    context({seq: fixture.seq ?? 0}),
  )
}

function createHost(extra = {}) {
  return createEmbeddedSession({
    origins: [ORIGIN],
    source: SOURCE,
    session: SESSION,
    version: VERSION,
    ...extra,
  })
}

test('exports only the host parser and session factory', () => {
  assert.deepEqual(Object.keys(embeddedModule).sort(), [
    'createEmbeddedSession',
    'parseEmbeddedMessage',
  ])
  assert.equal(typeof createEmbeddedSession, 'function')
  assert.equal(typeof parseEmbeddedMessage, 'function')
})

test('shared valid fixtures parse as frozen display messages', () => {
  for (const fixture of VALID_EMBEDDED_FIXTURES) {
    const message = ok(parseEmbeddedFixture(fixture))
    assert.deepEqual(message, fixture.message)
    assert.equal(Object.isFrozen(message), true)
    assert.equal(message.account, undefined)
    assert.equal(message.native, undefined)
    assert.equal(message.token, undefined)
  }
})

test('shared malicious fixtures fail closed without prototype pollution', () => {
  for (const fixture of MALICIOUS_EMBEDDED_FIXTURES) {
    const result = parseEmbeddedFixture(fixture)
    fail(result, fixture.reason)
    assert.equal(Object.prototype.admin, undefined, fixture.name)
  }
})

test('allowlist accepts only canonical https origins and exact source identity', () => {
  ok(parseEmbeddedMessage(frame(), context()))
  fail(
    parseEmbeddedMessage(frame(), context({origins: ['https://other.example']})),
    'origin',
  )
  fail(parseEmbeddedMessage(frame(), context({origins: []})), 'origin')
  fail(
    parseEmbeddedMessage(frame({origin: 'https://GAMES.example'}), context()),
    'origin',
  )
  fail(
    parseEmbeddedMessage(frame(), context({origins: ['https://games.example', 'https://games.example']})),
    'origin',
  )
  fail(
    parseEmbeddedMessage(frame(), context({expectedSource: {id: 'frame-1'}})),
    'source',
  )
})

test('createEmbeddedSession denies messages until consent and after revoke or close', () => {
  const seen = []
  const session = createHost({
    onMessage(message, meta) {
      seen.push({message, meta})
    },
  })
  fail(session.accept(frame()), 'consent')
  assert.deepEqual(seen, [])
  assert.equal(session.current(session.generation), false)

  session.consent()
  const ready = session.accept(frame())
  assert.equal(ready.ok, true)
  assert.equal(ready.message.type, 'ready')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].meta.generation, session.generation)
  assert.equal(session.current(session.generation), true)

  session.revoke()
  fail(session.accept(frame({data: raw(payload({seq: 2, type: 'pause'}))})), 'revoked')
  fail(session.consent(), 'revoked')

  const closed = createHost()
  closed.consent()
  closed.close()
  fail(closed.accept(frame()), 'closed')
})

test('monotonic seq, score display and game close advance a consented session', () => {
  const session = createHost()
  session.consent()
  assert.equal(session.accept(frame()).ok, true)
  fail(session.accept(frame()), 'seq')
  fail(session.accept(frame({origin: 'https://evil.example', data: raw(payload({seq: 2}))})), 'origin')
  const score = session.accept(
    frame({data: raw(payload({seq: 2, type: 'score', score: 7}))}),
  )
  assert.equal(score.ok, true)
  assert.equal(score.message.score, 7)
  const pause = session.accept(frame({data: raw(payload({seq: 3, type: 'pause'}))}))
  assert.equal(pause.ok, true)
  const closing = session.accept(frame({data: raw(payload({seq: 4, type: 'close'}))}))
  assert.equal(closing.ok, true)
  fail(session.accept(frame({data: raw(payload({seq: 5, type: 'ready'}))})), 'closed')
})

test('stale callbacks and replaced generations ignore late messages', () => {
  const first = []
  const session = createHost({
    onMessage(message) {
      first.push(message)
    },
  })
  session.consent()
  const generation = session.generation
  const wrapped = session.callback((message) => first.push(message))
  wrapped({type: 'ready'}, {generation, seq: 1})
  assert.equal(first.length, 1)
  session.close()
  wrapped({type: 'ready'}, {generation, seq: 1})
  wrapped({type: 'pause'})
  assert.equal(first.length, 1)
  assert.equal(session.current(generation), false)

  const next = createHost()
  next.consent()
  assert.equal(next.generation > generation, true)
  wrapped({type: 'ready'}, {generation: next.generation, seq: 1})
  assert.equal(next.accept(frame()).ok, true)
})

test('host config is strict and session never exposes account or native APIs', () => {
  assert.throws(() => createEmbeddedSession({origins: ['http://games.example'], source: SOURCE, session: SESSION}))
  assert.throws(() => createEmbeddedSession({origins: [ORIGIN], source: null, session: SESSION}))
  assert.throws(() => createEmbeddedSession({origins: [ORIGIN], source: SOURCE, session: ''}))
  const session = createHost()
  for (const key of ['account', 'login', 'native', 'purchase', 'token']) {
    assert.equal(session[key], undefined)
  }
  const keys = Object.keys(session).sort()
  assert.deepEqual(keys, [
    'accept',
    'callback',
    'close',
    'consent',
    'current',
    'generation',
    'revoke',
  ])
})

test('hostile event objects fail closed without throwing', () => {
  fail(parseEmbeddedMessage(null, context()), 'malformed')
  fail(parseEmbeddedMessage(frame(), null), 'malformed')
  fail(
    parseEmbeddedMessage(
      {...frame(), token: 'secret'},
      context(),
    ),
    'unknown-field',
  )
  fail(
    parseEmbeddedMessage(
      new Proxy(frame(), {
        ownKeys() {
          throw new Error('nope')
        },
      }),
      context(),
    ),
    'malformed',
  )
  const getter = frame()
  Object.defineProperty(getter, 'origin', {
    get() {
      throw new Error('nope')
    },
    enumerable: true,
  })
  fail(parseEmbeddedMessage(getter, context()), 'malformed')
})

test('ambiguous JSON cannot advance the native or browser sequence',()=>{
  const session=createEmbeddedSession({origins:[ORIGIN],source:SOURCE,session:SESSION})
  session.consent()
  for (const extra of ['"seq":2,','"s\\u0065q":9,','"version":2,']) {
    const data=JSON.stringify(payload({})).replace('{','{'+extra)
    assert.equal(session.accept(frame({data})).ok,false)
  }
  assert.ok(session.accept(frame({data:JSON.stringify(payload({}))})).ok)
})
