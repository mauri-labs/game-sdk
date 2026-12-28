// Host-owned launch lifecycle around validateLaunch. No DOM, no global state.
import {validateLaunch} from './launch.mjs'

function fail(reason) {
  return {ok: false, reason}
}

function invalid(value) {
  if (!value || typeof value !== 'object') return false
  return ('expiresAt' in value && (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now())) ||
    ('revoked' in value && value.revoked !== false) ||
    ('expired' in value && value.expired !== false) ||
    ('revocation' in value && value.revocation?.aborted !== false)
}

function granted(value) {
  return value === true || (value != null && typeof value === 'object' &&
    Object.hasOwn(value, 'ok') && value.ok === true && !invalid(value))
}

function denied(value) {
  return (
    value == null || value === false || invalid(value) ||
    (value !== null &&
      typeof value === 'object' &&
      Object.hasOwn(value, 'ok') &&
      value.ok === false)
  )
}

function aborted(record) {
  return record.closed || record.controller.signal.aborted
}

export function createLaunchSession(adapter) {
  let generation = 0
  let current = null
  let disposed = false

  function contextOf(record) {
    return {
      signal: record.controller.signal,
      generation: record.generation,
    }
  }

  function stale(record) {
    return disposed || record !== current || aborted(record)
  }

  async function leave(record) {
    const game = record.mounted
    if (game == null) return
    record.mounted = null
    if (typeof adapter.leave !== 'function') return
    try {
      await adapter.leave(game)
    } catch {}
  }

  async function dropPrepared(record) {
    if (record.inflight) return
    const handle = record.prepared
    if (handle == null) return
    record.prepared = null
    if (typeof adapter.disposePrepared !== 'function') return
    try {
      await adapter.disposePrepared(handle)
    } catch {}
  }

  async function restore(record, reason, result) {
    if (record.restored) return
    record.restored = true
    if (typeof adapter.restore !== 'function') return
    try {
      await adapter.restore({
        signal: record.controller.signal,
        generation: record.generation,
        launch: record.launch,
        reason,
        result,
      })
    } catch {}
  }

  async function settle(record, reason, {result, restoreHost = true} = {}) {
    abort(record)
    await leave(record)
    await dropPrepared(record)
    if (restoreHost && record === current) {
      await restore(record, reason, result)
      if (record === current) current = null
    }
  }

  function abort(record) {
    record.closed = true
    clearTimeout(record.deadline)
    try {
      record.controller.abort()
    } catch {}
  }

  async function start(request, capabilities) {
    if (disposed) return fail('disposed')
    const validated = validateLaunch(request, capabilities)
    if (!validated.ok) return validated

    const previous = current
    const record = {
      generation: ++generation,
      controller: new AbortController(),
      launch: validated.launch,
      prepared: null,
      mounted: null,
      phase: 'authorizing',
      closed: false,
      restored: false,
      resultTaken: false,
      inflight: false,
    }
    current = record
    if (previous) abort(previous)

    try {
      if (previous) {
        await leave(previous)
        if (!previous.inflight)
          await dropPrepared(previous)
      }
      if (stale(record)) {
        await settle(record, disposed ? 'disposed' : 'cancelled', {
          restoreHost: record === current,
        })
        return fail(disposed ? 'disposed' : 'cancelled')
      }

      const authorized = await adapter.authorize(record.launch, contextOf(record))
      if (stale(record)) {
        await settle(record, disposed ? 'disposed' : 'cancelled')
        return fail(disposed ? 'disposed' : 'cancelled')
      }
      if (!granted(authorized)) {
        await settle(record, 'unauthorized')
        return fail('unauthorized')
      }

      // The ticket is consumed at handoff. Revocation stays live during play.
      const revoke = () => {
        if (!stale(record)) void settle(record, 'unauthorized')
      }
      if (authorized.revocation) {
        authorized.revocation.addEventListener('abort', revoke, {
          once: true, signal: record.controller.signal,
        })
      }
      if (authorized.expiresAt !== undefined) {
        const delay = authorized.expiresAt - Date.now()
        if (delay <= 0 || delay > 2147483647) {
          await settle(record, 'unauthorized')
          return fail('unauthorized')
        }
        record.deadline = setTimeout(revoke, delay)
      }
      record.phase = 'consenting'
      const consented = await adapter.consent(record.launch, contextOf(record))
      if (stale(record)) {
        await settle(record, disposed ? 'disposed' : 'cancelled')
        return fail(disposed ? 'disposed' : 'cancelled')
      }
      if (!granted(authorized)) {
        await settle(record, 'unauthorized')
        return fail('unauthorized')
      }
      if (!granted(consented)) {
        await settle(record, 'consent')
        return fail('consent')
      }

      record.phase = 'preparing'
      let prepared
      record.inflight = true
      try {
        prepared = await adapter.prepare(record.launch, contextOf(record))
      } catch {
        record.inflight = false
        if (stale(record)) {
          await settle(record, disposed ? 'disposed' : 'cancelled')
          return fail(disposed ? 'disposed' : 'cancelled')
        }
        await settle(record, 'prepare')
        return fail('prepare')
      }
      record.inflight = false
      if (prepared && prepared.ok !== false) record.prepared = prepared
      if (stale(record)) {
        if (record.prepared == null) record.prepared = prepared
        await settle(record, disposed ? 'disposed' : 'cancelled')
        return fail(disposed ? 'disposed' : 'cancelled')
      }
      if (!granted(authorized) || !granted(consented)) {
        await settle(record, 'unauthorized')
        return fail('unauthorized')
      }
      if (denied(prepared)) {
        await settle(record, 'prepare')
        return fail('prepare')
      }
      record.prepared = prepared

      record.phase = 'entering'
      let mounted
      record.inflight = true
      try {
        mounted = await adapter.enter(
          record.launch,
          record.prepared,
          contextOf(record),
        )
      } catch {
        record.inflight = false
        if (stale(record)) {
          await settle(record, disposed ? 'disposed' : 'cancelled')
          return fail(disposed ? 'disposed' : 'cancelled')
        }
        await settle(record, 'enter')
        return fail('enter')
      }
      record.inflight = false
      if (mounted && mounted.ok !== false) record.mounted = mounted
      if (stale(record)) {
        if (record.mounted == null) record.mounted = mounted
        await settle(record, disposed ? 'disposed' : 'cancelled')
        return fail(disposed ? 'disposed' : 'cancelled')
      }
      if (!granted(authorized) || !granted(consented) || denied(prepared)) {
        await settle(record, 'unauthorized')
        return fail('unauthorized')
      }
      if (denied(mounted)) {
        await settle(record, 'enter')
        return fail('enter')
      }
      record.mounted = mounted
      clearTimeout(record.deadline)
      record.phase = 'playing'
      return {ok: true, launch: record.launch, generation: record.generation}
    } catch {
      record.inflight = false
      if (stale(record)) {
        await settle(record, disposed ? 'disposed' : 'cancelled')
        return fail(disposed ? 'disposed' : 'cancelled')
      }
      const reason =
        record.phase === 'consenting'
          ? 'consent'
          : record.phase === 'preparing'
            ? 'prepare'
            : record.phase === 'entering'
              ? 'enter'
              : 'unauthorized'
      await settle(record, reason)
      return fail(reason)
    }
  }

  async function cancel() {
    if (disposed) return fail('disposed')
    const record = current
    if (!record) return {ok: true}
    abort(record)
    await leave(record)
    if (!record.inflight)
      await dropPrepared(record)
    if (record === current) await restore(record, 'cancelled')
    if (record === current) current = null
    return {ok: true}
  }

  async function finish(owner, result) {
    if (disposed) return fail('disposed')
    const record = current
    if (!record || record.generation !== owner || record.phase !== 'playing' || record.mounted == null)
      return fail('inactive')
    if (record.resultTaken) return fail('result')
    record.resultTaken = true
    record.phase = 'revalidating'
    let access
    try {
      access = await adapter.revalidate(
        record.launch,
        result,
        contextOf(record),
      )
    } catch {
      if (stale(record)) {
        await settle(record, disposed ? 'disposed' : 'cancelled')
        return fail(disposed ? 'disposed' : 'cancelled')
      }
      await settle(record, 'revalidate')
      return fail('revalidate')
    }
    if (stale(record)) {
      await settle(record, disposed ? 'disposed' : 'cancelled')
      return fail(disposed ? 'disposed' : 'cancelled')
    }
    if (!granted(access)) {
      await settle(record, 'revalidate')
      return fail('revalidate')
    }
    await settle(record, 'finished', {result})
    return {
      ok: true,
      result,
      launch: record.launch,
      generation: record.generation,
    }
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    const record = current
    current = null
    if (!record) return
    abort(record)
    await leave(record)
    if (!record.inflight)
      await dropPrepared(record)
    await restore(record, 'disposed')
  }

  return {start, cancel, finish, dispose}
}
