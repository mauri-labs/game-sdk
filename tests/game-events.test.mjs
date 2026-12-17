import test from 'node:test'
import assert from 'node:assert/strict'
import {gameEventStream} from '../sdk/game-events.mjs'

function be32(n) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, n)
  return bytes
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function bodyFrom(chunks, {hang = false} = {}) {
  let i = 0
  return {
    getReader() {
      return {
        read() {
          if (i < chunks.length)
            return Promise.resolve({done: false, value: chunks[i++]})
          if (hang) return new Promise(() => {})
          return Promise.resolve({done: true, value: undefined})
        },
      }
    },
  }
}

async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

test('one stream, credentials, bounded retry, stop clears backoff', async () => {
  const events = [], fetches = []
  let retry, lost = 0
  const stream = gameEventStream('/v1/events?client=game', (e) => events.push(e), {
    decode: (bytes) => String.fromCharCode(...bytes),
    unavailable: () => lost++,
    random: () => 0.5,
    schedule: (fn, ms) => (retry = {fn, ms}),
    cancel: () => {
      retry = undefined
    },
    fetchImpl: (url, init) => {
      fetches.push({url, init})
      return Promise.resolve({ok: false, status: 503, body: null})
    },
  })
  stream.start()
  stream.start()
  await flush()
  assert.equal(fetches.length, 1)
  assert.equal(fetches[0].url, '/v1/events?client=game')
  assert.equal(fetches[0].init.credentials, 'include')
  assert.equal(fetches[0].init.headers.Accept, 'application/msgpack')
  assert.equal(retry.ms, 1000)
  assert.equal(lost, 1)
  retry.fn()
  await flush()
  assert.equal(fetches.length, 2)
  assert.equal(retry.ms, 2000)
  stream.stop()
  assert.equal(retry, undefined)
  assert.ok(fetches.at(-1).init.signal.aborted)
  assert.deepEqual(events, [])
})

test('keepalive, coalesced and partial frames; stale callbacks ignored', async () => {
  const events = []
  let phase = 0, retry, controllers = []
  const a = Uint8Array.of(65)
  const b = Uint8Array.of(66, 67)
  const first = concat(be32(0), be32(a.length), a)
  const second = concat(be32(b.length), b)
  const stream = gameEventStream('/events', (e) => events.push(e), {
    decode: (bytes) => String.fromCharCode(...bytes),
    random: () => 0.5,
    schedule: (fn, ms) => (retry = {fn, ms}),
    cancel: () => {
      retry = undefined
    },
    fetchImpl: (_url, init) => {
      phase++
      controllers.push(init.signal)
      if (phase === 1) {
        return Promise.resolve({
          ok: true, headers: new Headers({'Content-Type':'application/msgpack'}),
          body: bodyFrom(
            [first.subarray(0, 3), first.subarray(3), second],
            {hang: true},
          ),
        })
      }
      return Promise.resolve({
        ok: true, headers: new Headers({'Content-Type':'application/msgpack'}),
        body: bodyFrom([concat(be32(1), Uint8Array.of(90))], {hang: true}),
      })
    },
  })
  stream.start()
  await flush()
  assert.deepEqual(events, ['A', 'BC'])
  assert.equal(retry, undefined)
  stream.stop()
  assert.ok(controllers[0].aborted)
  stream.start()
  await flush()
  assert.deepEqual(events, ['A', 'BC', 'Z'])
  assert.equal(controllers[0].aborted, true)
  assert.equal(controllers[1].aborted, false)
})

test('oversize and eof retry with exponential jitter; stop aborts waiters', async () => {
  const events = []
  let phase = 0, retry, lost = 0
  const stream = gameEventStream('/events', (e) => events.push(e), {
    decode: (bytes) => bytes[0],
    unavailable: () => lost++,
    random: () => 0.5,
    schedule: (fn, ms) => (retry = {fn, ms}),
    cancel: () => {
      retry = undefined
    },
    fetchImpl: (_url, init) => {
      phase++
      if (phase === 1) {
        return Promise.resolve({
          ok: true, headers: new Headers({'Content-Type':'application/msgpack'}),
          body: bodyFrom([be32(1048577)]),
        })
      }
      if (phase === 2) {
        return Promise.resolve({ok: true, headers: new Headers({'Content-Type':'application/msgpack'}), body: bodyFrom([])})
      }
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        )
      })
    },
  })
  stream.start()
  await flush()
  assert.equal(lost, 1)
  assert.equal(retry.ms, 1000)
  assert.deepEqual(events, [])
  retry.fn()
  await flush()
  assert.equal(lost, 2)
  assert.equal(retry.ms, 2000)
  assert.deepEqual(events, [])
  retry.fn()
  await flush()
  stream.stop()
  assert.equal(retry, undefined)
  assert.deepEqual(events, [])
})
