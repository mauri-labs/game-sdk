// One credentialed game invalidation stream. The server sends a snapshot hint
// after subscribing, including on reconnect. Callers refetch authorized state.
const MAX = 1048576

export function gameEventStream(url, receive, {
  decode,
  unavailable = () => {},
  fetchImpl = globalThis.fetch,
  schedule = setTimeout,
  cancel = clearTimeout,
  random = Math.random,
} = {}) {
  let controller, retry, delay = 1000, running = false
  function drop() {
    const old = controller
    controller = undefined
    cancel(retry)
    retry = undefined
    try {
      old?.abort()
    } catch {}
  }
  function lost() {
    drop()
    if (!running) return
    retry = schedule(start, Math.round(delay * (0.8 + random() * 0.4)))
    delay = Math.min(250000, delay * 2)
    unavailable()
  }
  async function pump(current) {
    const header = new Uint8Array(4)
    const lengths = new DataView(header.buffer)
    let offset = 0, body
    try {
      const response = await fetchImpl(url, {
        credentials: 'include',
        headers: {Accept: 'application/msgpack'},
        signal: current.signal,
      })
      if (controller !== current) return
      if (!response.ok || !response.body ||
          response.headers.get('content-type')?.split(';',1)[0].trim() !== 'application/msgpack') throw Error('Event stream unavailable')
      const reader = response.body.getReader()
      for (;;) {
        const {value, done} = await reader.read()
        if (controller !== current) return
        if (done) throw Error('Event stream closed')
        for (let cursor = 0; cursor < value.byteLength; ) {
          const target = body || header
          const n = Math.min(target.length - offset, value.byteLength - cursor)
          target.set(value.subarray(cursor, cursor + n), offset)
          cursor += n
          offset += n
          if (offset !== target.length) continue
          offset = 0
          if (body) {
            const payload = body
            body = undefined
            delay = 1000
            const message = decode(payload)
            if (controller !== current) return
            receive(message)
            if (controller !== current) return
            continue
          }
          const size = lengths.getUint32(0)
          if (!size) {
            delay = 1000
            continue
          }
          if (size > MAX) throw Error('Event frame too large')
          body = new Uint8Array(size)
        }
      }
    } catch {
      if (controller === current) lost()
    }
  }
  function start() {
    if (running && controller) return
    running = true
    cancel(retry)
    retry = undefined
    const current = (controller = new AbortController())
    void pump(current)
  }
  return {
    start,
    stop() {
      running = false
      drop()
      delay = 1000
    },
  }
}
