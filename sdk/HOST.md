# SDK host integration

These modules help a host admit a game, run one launch at a time, and read messages from an embedded game. They perform no DOM access, network I/O, or account handling. The host supplies capabilities, access decisions, and resource management.

| Module | Exports | Role |
| --- | --- | --- |
| `sdk/launch.mjs` | `validateLaunch` | Check a launch request against host capabilities |
| `sdk/launch-session.mjs` | `createLaunchSession` | Drive the launch lifecycle through a host adapter |
| `sdk/embedded-session.mjs` | `parseEmbeddedMessage`, `createEmbeddedSession` | Accept messages from an isolated HTML5 game |
| `sdk/native/src/launch.rs` | `launch::validate`, `launch::Launch`, `launch::LaunchLimits` | Validate a native `data-v1` launch from JSON bytes |

Type declarations live beside the JavaScript modules in `.d.mts` files.

## Launch validation

`validateLaunch(request, capabilities)` returns `{ok: true, launch}` with a frozen copy of the request, or `{ok: false, reason}`. Both inputs must be plain objects with enumerable data properties. Unknown fields are rejected.

The request requires `protocol`, `gameId`, `version`, `entry`, `execution`, `format`, `features`, `locale`, `limits`, `size`, and `profile`. `invitationId` and `returnId` are optional.

Capabilities require `gameId`, `protocol`, `formats`, `features`, `executions`, `entries`, `profiles`, `maxSize`, and `device`. `versions`, `offline`, and `standalone` are optional.

- `protocol` is `1` on both sides, and both `gameId` values must match.
- `gameId` matches `^[a-z][a-z0-9-]{0,63}$`. `version` is `major.minor.patch` with an optional prerelease suffix.
- `entry` is a relative path of at most 256 characters and must be listed in `entries`. Absolute paths, dot segments, hidden segments, queries, and encoded characters are rejected.
- `web` execution uses `html` or `zip`. `native` execution uses `data-v1`, and its `entry` must follow the `gameId` pattern.
- Features are `canvas`, `phaser`, `react`, `wasm`, `webgl`, `webgpu`, `audio`, `graphics`, `social`, `match`, `storage`, `pointer`, `touch`, `vehicle.v1`, `vehicle.v2`, `world.v1`, and `objectives.v1`. Every requested feature must be offered by the host.
- `size`, `maxSize`, and the `memory`, `width`, and `height` of `limits` and `device` are positive safe integers. The request may not exceed the host values. The host chooses the units.
- `solo` excludes `social` and `match`. `social` requires `social` and excludes `match`. `match` requires `match`.
- When `versions` is present, the requested version must be listed. Omit optional fields instead of setting them to `undefined`.
- `offline: true` or `standalone: true` allows only `solo` play without `social`, `match`, or `invitationId`.
- The returned launch deduplicates features and normalizes locale casing.

Failure reasons are `protocol`, `malformed`, `unknown-field`, `unknown-token`, `traversal`, `format`, `entry`, `execution`, `capability`, `size`, `limits`, `feature`, `version`, and `offline`.

Validation only checks compatibility. Build capabilities from trusted host state, and keep credentials out of the request.

## Launch lifecycle

`createLaunchSession(adapter)` returns `start`, `cancel`, `finish`, and `dispose`.

1. `start(request, capabilities)` validates the request. A validation failure returns immediately and leaves any active launch untouched.
2. A valid start replaces the active launch, then calls `authorize`, `consent`, `prepare`, and `enter`.
3. On success it returns `{ok: true, launch, generation}`.
4. `finish(generation, result)` calls `revalidate`, tears down the launch, and returns the result.
5. Teardown aborts the context signal, then runs `leave`, `disposePrepared`, and `restore`.

| Adapter method | Expected return |
| --- | --- |
| `authorize(launch, context)` | Access decision |
| `consent(launch, context)` | Consent decision |
| `prepare(launch, context)` | Prepared handle |
| `enter(launch, prepared, context)` | Mounted game handle |
| `revalidate(launch, result, context)` | Decision on the result |
| `leave(mounted)` | Optional cleanup |
| `disposePrepared(prepared)` | Optional cleanup |
| `restore({signal, generation, launch, reason, result})` | Optional host UI restoration |

Each method may return a value or a promise. `context` is `{signal, generation}`.

### Example

This module runs as-is when saved in `sdk/`. Replace the stub decisions and the frame object with host implementations.

```js
import {validateLaunch} from './launch.mjs'
import {createLaunchSession} from './launch-session.mjs'
import {createEmbeddedSession} from './embedded-session.mjs'

const request = {
  protocol: 1,
  gameId: 'demo',
  version: '1.0.0',
  entry: 'index.html',
  execution: 'web',
  format: 'html',
  features: ['graphics'],
  locale: 'en-US',
  limits: {memory: 64_000_000, width: 800, height: 600},
  size: 2048,
  profile: 'solo',
}

const capabilities = {
  gameId: 'demo',
  protocol: 1,
  formats: ['html'],
  features: ['graphics'],
  executions: ['web'],
  entries: ['index.html'],
  profiles: ['solo'],
  maxSize: 10_000_000,
  device: {memory: 256_000_000, width: 1920, height: 1080},
  versions: ['1.0.0'],
}

const lease = new AbortController()
const origin = 'https://games.example'
const frame = {}
let bridge

const session = createLaunchSession({
  authorize: () => ({
    ok: true,
    expiresAt: Date.now() + 30_000,
    revocation: lease.signal,
  }),
  consent: () => true,
  prepare: (launch, {signal}) => {
    signal.throwIfAborted()
    return {entry: launch.entry}
  },
  enter: (launch, prepared, {generation}) => {
    bridge = createEmbeddedSession({
      origins: [origin],
      source: frame,
      session: `play_${generation}`,
    })
    bridge.consent()
    return {prepared, bridge}
  },
  leave: (game) => game.bridge.close(),
  disposePrepared: () => {},
  revalidate: (launch, result) =>
    validateLaunch(launch, capabilities).ok && Number.isSafeInteger(result?.score),
  restore: ({reason}) => console.log('restored:', reason),
})

const started = await session.start(request, capabilities)
if (!started.ok) throw new Error(started.reason)

const accepted = bridge.accept({
  origin,
  source: frame,
  data: JSON.stringify({
    version: 1,
    session: `play_${started.generation}`,
    seq: 1,
    type: 'score',
    score: 10,
  }),
})
if (!accepted.ok) throw new Error(accepted.reason)

const finished = await session.finish(started.generation, {
  score: accepted.message.score,
})
console.log(finished.ok ? finished.result : finished.reason)
await session.dispose()
```

In production, generate an unpredictable session ID for each embedded document and check current access and capabilities inside `authorize` and `revalidate`.

## Authority and cancellation

### Decisions

`authorize`, `consent`, and `revalidate` grant access only with `true` or an object whose own `ok` property is `true`. Anything else fails closed. These conditions also invalidate a decision.

- `expiresAt` is present and is not a safe integer later than `Date.now()`
- `revoked` or `expired` is present and is not `false`
- `revocation` is present and is not an unaborted `AbortSignal`

`prepare` and `enter` handles are rejected when they are `null`, `undefined`, `false`, `{ok: false}`, or carry any of the invalid conditions above. Avoid using those field names for unrelated handle data.

The authorize grant is rechecked after `consent`, `prepare`, and `enter`. The consent decision is rechecked after `prepare` and `enter`, and the prepared handle is rechecked after `enter`. A failure at these rechecks reports `unauthorized`.

### Expiry and revocation

- `authorize`'s `expiresAt` is a handoff deadline. It must be no more than `2147483647` ms in the future. The timer is cleared once `enter` succeeds, so it does not end play.
- Only `authorize`'s `revocation` signal is watched continuously. Aborting it tears down the launch and restores with `unauthorized`.
- Other flags are inspected only at the checkpoints above. Use the revocation signal or `cancel()` to stop a running game.
- `finish` does not recheck the original grant. `revalidate` must enforce current access.

### Results

`finish` accepts only the exact numeric `generation` of the launch currently playing. Otherwise it returns `inactive`. A launch can be finished once. The result is passed through unchanged, so `revalidate` is responsible for validating it. A denied result is dropped, and the launch is still torn down.

### Cancellation limits

- `cancel()` aborts the active launch and restores with `cancelled`. It is a no-op when idle. The session can be started again afterward.
- `dispose()` permanently closes the session. Later calls return `disposed`.
- A replacement start tears down the previous launch without calling `restore` for it.
- Cancellation is cooperative. `cancel()` and `dispose()` do not wait for an in-flight adapter call, so adapter methods should honor `context.signal`.
- A handle returned late by `prepare` or `enter` is cleaned up when that call settles. During an in-flight `enter`, the prepared handle stays alive until the late game has been left.
- `restore` can run before that late cleanup, and a slow `restore` can overlap a newer launch. Use `generation` to avoid overwriting newer host state.
- If revocation interrupts an in-flight phase, `restore` receives `unauthorized` while the pending call may resolve with `cancelled`.
- Cleanup errors are ignored. Failed launches are not retried automatically.
- If `prepare` or `enter` throws, or returns `{ok: false}` for a live launch, that method must release its own partial resources. Cleanup hooks should tolerate any non-null value, because a stale call forwards whatever was returned.

## Embedded messages

`parseEmbeddedMessage(event, context)` validates one message. `event` must be a plain `{origin, source, data}` object, so copy those fields out of a browser `MessageEvent`.

The context requires `origins`, `session`, and `seq`, plus `source` or `expectedSource`. Optional fields are `origin`, `version`, and `maxBytes`. `seq` is the last accepted sequence number.

- `origins` holds up to 64 unique canonical HTTPS origins, such as `https://games.example`. The opaque origin `null` is rejected.
- `source` is compared by identity.
- `session` is 1 to 64 characters from `[A-Za-z0-9_-]`.
- `data` is a JSON string, `Uint8Array`, or `ArrayBuffer` of at most 2048 bytes. `maxBytes` can lower that limit. Parsed objects, invalid UTF-8, a BOM, and duplicate keys are rejected.
- The payload is `{version: 1, session, seq, type}` with `seq` equal to the previous value plus one.
- `type` is `ready`, `pause`, `close`, or `score`. Only `score` carries a `score` integer from 0 to 1,000,000,000.

`createEmbeddedSession({origins, source, session, version?, maxBytes?, onMessage?})` tracks the sequence, starting at 0. Invalid configuration throws a `TypeError`.

- `accept(event)` returns `consent` until `consent()` is called.
- `revoke()` and `close()` are permanent. An accepted `close` message closes the session after `onMessage` runs.
- `onMessage(message, {generation, seq})` runs synchronously, and its errors are ignored.
- `current(generation)` is true only while this session is consented and live. `callback(handler)` wraps a handler that runs only in that state and with a matching `meta.generation`.
- Creating another session does not close an earlier one.

Treat these messages as untrusted display input. The host remains responsible for isolating the frame.

## Native launch validation

`sdk/native/src/launch.rs` is exposed as the `launch` module of the crate in `sdk/native`.

```rust
use mauri_game_host::launch;

let launch = launch::validate(request_bytes, capabilities_bytes)?;
println!("{} {}", launch.game_id, launch.entry);
```

`validate(request: &[u8], capabilities: &[u8]) -> Result<Launch, String>` takes two JSON documents with the same camelCase fields as the JavaScript API. It returns a `Launch` with snake_case fields, or a reason string.

- Each document must be 1 to 65,536 bytes of JSON. Duplicate keys and trailing data are `malformed`.
- Only `native` execution with `data-v1` is accepted. An otherwise valid `web` request is rejected with `execution`.
- A non-string `execution`, `profile`, or `format` is reported as `malformed`.
- Numbers follow the JavaScript safe-integer rules.

This function is a Rust API only. The native host provides its own authorization, consent, and lifecycle.

## Tests

Run the checks from the repository root.

```sh
node --test tests/launch.test.mjs tests/launch-session.test.mjs tests/embedded-session.test.mjs tests/launch-revisions.test.mjs
cargo test --locked --manifest-path sdk/native/Cargo.toml launch::
```

- `tests/launch.test.mjs` covers admission rules and hostile input.
- `tests/launch-session.test.mjs` covers ordering, expiry, revocation, replacement, and late cleanup.
- `tests/embedded-session.test.mjs` covers message parsing and the embedded session states.
- `tests/launch-revisions.test.mjs` covers capability revisions, rollback, and access rechecks.
- The unit tests in `sdk/native/src/launch.rs` cover the native validator.
