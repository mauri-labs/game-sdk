# Mauri Game SDK

[Host launch example and compatibility checks](sdk/launch-guide.md)

Build a browser mini-game with Canvas, Phaser or React. The CLI packages it for Mauri, Yandex Games, Playgama and CrazyGames. Local development requires Bun 1.5.0. No platform account or private checkout is required.

[Host launch, revocation and return](sdk/HOST.md)

Only `dg new --template phaser` installs Phaser, inside that project from the template lockfile. Canvas and React games do not require Phaser.

## First game

Install this repository in a new directory.

```sh
bun add github:mauri-labs/game-sdk
bunx dg init
bunx dg new fireflies --template canvas
bunx dg dev fireflies
```

Open the printed address. Edit the files under `games/fireflies`, including the scoring rules in `game.json`. Stop the preview with Ctrl+C and run `bunx dg build fireflies`. Find the exports under `out/`. Use `--target portal` for a single build.

To import an existing project, run `bunx dg add ./my-game`. Install that project's dependencies first. Commit your workspace manifest and game sources in your own repository.

## Runtime

The CLI bundles one of three SDK profiles per game. Games without `multiplayer` or
`social` get the solo profile and omit social and match code. Set `"social": true`
to include the social bridge alone. Any `multiplayer` block, including an empty
object, selects the match profile with social and Arena client code. The generated
portal SDK for native embedding always uses the match profile. Platform catalog
builds for individual games follow the same rules per slug.

HTML games receive `window.MauriGames`. React games receive an `sdk` prop. Call these methods at the corresponding points in the game lifecycle.

```js
sdk.ready()
sdk.startRun()
sdk.pause('menu')
sdk.resume('menu')
sdk.finish({ score: 42 }, 'completed')
```

Match the score fields to your manifest. Call `abandon` on early exit. Subscribe to platform pause and mute changes. Check reward availability before displaying a reward action. See the [complete runtime types](sdk/global.d.ts), [templates](templates) and [CLI guide in Russian](cli/README.md). Verify ads and leaderboards in each publisher's environment.

## Portal integration

The CLI reads `workspace.json` in the working directory or the path in `DG_WORKSPACE`. Paths inside the manifest are relative to that file.

```json
{"portal":"web","games":["games/fireflies"]}
```

Only portal maintainers need `dg sync portal`. It replaces generated catalog and component directories and updates game bundles in the configured portal. Keep hand-written files outside generated directories.

## Development

Run `bun install --frozen-lockfile` and `bun run check`. Set `MAURI_BROWSER_TEST=1` to exercise the templates in installed Chrome. Run `bun pm pack` to create a local installer. The SDK is MIT licensed. Third-party platform SDKs have their own terms.

## Multiplayer and social actions (development branch)

Set `multiplayer.origin` in game.json to the public Arena endpoint. Set `multiplayer.inviteBase` to the canonical game URL and optionally enable `multiplayer.bots` when the rules implement a bot seat. Override the endpoint at build time with MAURI_LOBBY_ORIGIN. Each external platform needs network access to the lobby and match socket.

```js
const sdk = window.MauriGames;
sdk.ready();
const lobby = sdk.multiplayer;
const context = await lobby.openLobby({
  title: 'Duel',
  code: new URLSearchParams(location.search).get('room')
});
const match = lobby.connectMatch({
  context,
  refreshContext: lobby.refreshContext,
  onState: view => render(view),
  onFinished: result => showResult(result)
});
// In the input handler call match.sendInput(command).
// On an explicit exit call match.leave(). On teardown call match.dispose().
```

For custom UI use findMatch, createRoom, join, playBot, rematch and cancel. A waiting callback receives the room code. Share inviteURL(), which contains only that code. Applications with their own lobby can supply a request adapter to createMultiplayer from sdk/multiplayer.js. External servers using their own wire protocol can use Game SDK lifecycle events independently. Client scores are informational unless confirmed by the authoritative host.

Use `await sdk.social.capabilities()` before offering actions. Portal frames can request inviteFriend, openProfile, addFriend, openChat and shareGame. Other hosts can register a local action handler via sdk.social.registerSocial. Browser sharing and manual room codes work without platform contacts. Native engine integrations can bridge these calls through their Web export.

Set `multiplayer.spectators` only for games with a public spectator view. Enable the matching game on the Arena host. A watcher receives a read-only context and must never submit player results. Use `match.react('👏')` and `onReaction` for applause. Use `match.signal('ready')` and `onSignal` for short signals. On exit, dispose the match and call `lobby.forgetRoom()`. Use `cancel()` for a room still waiting for players.

Set `multiplayer.maxSeats` to an integer from 2 through 8. Above two, the lobby shows a size selector for quick matches and private rooms. Custom interfaces can call `findMatch(onWait, seats)` or `createRoom(onWait, seats)`. The default is two. Configure the same limit on Arena. Invitations and rematches inherit the room size. Bot matches always use two seats.

Lobby HTTP POSTs to `/lobby` use MessagePack by default (`Content-Type: application/msgpack`
on the request and response). The bundled client encodes and decodes those bodies with
`@mauri-labs/multiplayer-sdk/msgpack`.

The match WebSocket negotiates transport automatically unless overridden. Default
`encoding` is `auto`, which offers `arena.protobuf.v1` first and `arena.json.v1` second.
Third-party or legacy JSON-only hosts must pass `encoding: "json"` to `connectMatch`
so negotiation skips protobuf. Pass `encoding: "protobuf"` to require the binary
subprotocol. Game callbacks and JavaScript payloads stay the same in every mode.

Mauri Arena releases require `multiplayer.wireSchema` in `game.json`. Declare Input,
View, Result and optional Round field shapes there so the host manifest matches game
code. On a protobuf connection the server sends the active schema after authentication
and the bundled client types Input, View and Result from it. Optional Round fields merge
back into each view and retransmit when they change. Reconnect delivers a fresh schema
and baseline. Keep numeric units aligned with payloads and the release manifest. JSON
mode uses the same field names without runtime schema frames.

For duels with distinct sides set `multiplayer.firstSeatLabels` to two labels in seat
order, for example `["Х", "О"]`. The lobby defaults to either side. Custom clients can
request seat 0 or 1 with `findMatch(onWait, 2, firstSeat)`, `createRoom(onWait, 2, firstSeat)`
or `playBot(firstSeat)`. Joining an invitation uses the available seat.

### Local practice
Pass an optional async `localBot({firstSeat})` factory to `multiplayer.openLobby`. Return an Arena local context with a connect method. The lobby keeps the side choice for a new local rematch. Use `startRun(context.local ? 'training' : 'normal')`. A local result is untrusted. Direct `playBot()` remains the hosted API. Open the game with `?arena=server` to exercise the hosted bot through the same lobby. This test switch is not an access control.

### Lobby connection estimate
Set `multiplayer.latencyProfile` to `realtime`, `timed` or `turn`. The optional lobby indicator samples HEAD /healthz at the configured match origin. A warm-up precedes a rolling median of up to seven samples. Good/fair limits in milliseconds are 80/160, 200/500 and 500/1200 respectively. Repeated spikes or missing samples lower the rating. This is an HTTP travel-time estimate, including request handling. Opaque responses cannot confirm service health. No match is created. Closing the lobby stops probes.

### Match input acknowledgements

In connectMatch, onAck(sequence) reports simulation processing and
onSavedAck(sequence) reports durable recovery progress. The corresponding
state fields are processedAck and optional ack. Local practice has no saved
cursor. Keep the same connection object during reconnect so Arena can replay
outstanding inputs. Handle sendInput returning false. Only the terminal
result is authoritative for awards. See the [Arena wire contract](https://github.com/mauri-labs/multiplayer-sdk/blob/main/docs/wire.md).

## Adaptive rendering

Every game can use the lazy `sdk.graphics` controller from Mauri Engine.
Feed it one timestamp per rendered frame. Resize the backing surface on viewport
or tier changes, keeping simulation, input and CSS dimensions in logical units.

```js
const graphics = sdk.graphics
function resize() {
  const [w, h] = graphics.dimensions(canvas.clientWidth, canvas.clientHeight)
  canvas.width = w
  canvas.height = h
}
let tier = graphics.tier
function draw(now) {
  graphics.frame(now)
  if (tier !== graphics.tier) {
    tier = graphics.tier
    resize()
  }
  // Render using the current logical viewport.
}
```

Call resize once at startup. Use `graphics.pause()` when suspending your render
loop and `graphics.setMode('auto' | 'low' | 'normal' | 'high')` for overrides.
The SDK owns disposal. DOM-only games can skip graphics entirely. No extra frame
loop runs. Learned quality is scoped to the game slug and device class.

Edit the controller in mauri-labs/engine. Maintainers import the exact module and
MIT license with `bun tools/sync-engine.mjs ../engine FULL_COMMIT`. Run the same
command without the commit to compare the snapshot against the checkout.
`bun run check` verifies its checksums offline.

### Game data and platform startup

Await `sdk.initialized`, then use `sdk.loadData(name)` and `sdk.saveData(name, value)` for game progress and settings. The SDK maps these calls to each host's storage; do not substitute a browser save after a failed host read. Read `sdk.language` after initialization. Report asset progress with `sdk.loadingProgress(percent)` and call `sdk.ready()` when the first interactive frame has appeared. Check `sdk.canUseKey('Escape')` before binding platform-reserved keys.

### Game event stream

Portal backends can push credentialed invalidation hints over a long-lived HTTP stream.
Import the standalone helper from the published package. It is not part of the default
game runtime bundle.

```js
import { gameEventStream } from '@mauri-labs/game-sdk/sdk/game-events.mjs'
import { decode } from '@mauri-labs/multiplayer-sdk/msgpack'

const stream = gameEventStream(
  new URL('/v1/events?client=game', apiOrigin),
  (message) => { /* refetch authorized state after the snapshot hint */ },
  { decode },
)
stream.start()
// Call stream.stop() on teardown.
```

The client requests `application/msgpack`, sends cookies on the fetch, parses length-prefixed
frames and calls `unavailable` before exponential backoff reconnect. Supply a `decode`
function for each payload body. Hints are advisory. Refetch authoritative state after
each message.

Focused checks live in `tests/game-events.test.mjs`, `tests/profiles.test.mjs`,
`tests/transport.test.mjs`, `tests/multiplayer.test.mjs` and `tests/sdk.test.mjs`.

## Connection quality

The host retains game thresholds and user-facing recommendations.
The transport probe and sample summary originate in Multiplayer SDK
(`sdk/browser/link-metrics.js`). Import the pinned package via `@mauri-labs/multiplayer-sdk/link-metrics`.

### Asset loading and startup

Use `MauriGames.assets.load(key, phase, factory)` with a stable key per resource
and a factory returning a promise. Await critical resources before calling
`ready()`. Background work runs at idle after ready, so never await it during
startup. Demand work starts when requested and promotes queued background work.
Concurrent callers share a promise. Successful results stay cached for the
session and the next request retries failed loads. Use `assets.stats()` for
per-key timings and the Performance marks `mauri:ready` and `mauri:first-run`
for local diagnostics. Streaming media can stay in the browser's Audio API.

For packaged targets, the adjacent .size.json reports ZIP entries and estimated
critical compressed bytes. Set source.deferred and source.demand in game.json
to lists of exact paths or directory prefixes ending in /. These annotations
describe the default startup, do not change runtime loading and are independent
of HTTP compression, caching, saved preferences and platform overlays.

### Reproducible still images

Declare source.images in game.json as an array of recipes. Each recipe
has input (original outside public files), output (.webp), quality (0–100)
and optionally thumbnail (.webp, 184×104 bottom-left crop). Paths are
relative to the game folder. Do not point at a previous derivative.
Run `dg images <slug> --compare` to compare q55/68/78 via cwebp, plus
AVIF (ffmpeg with libsvtav1, opaque images) and JPEG XL (ImageMagick)
when available. Compare reports bytes, not visual equivalence. Check
details, seams and device decoding before selecting the WebP quality.
Use `dg images <slug>` to regenerate and copy printed SHA-256 values
to inputHash, outputHash and thumbnailHash (if used) in each recipe.
The tools cwebp and magick are needed for generation only.
`dg images <slug> --check` and regular builds verify committed files
without codecs. Keep game masters outside the static root.

## Package a standalone 2D game locally

Use a self-contained HTML game that calls `window.MauriGames` when available. The single-player manifest uses a descending `points` score. Pass a new directory and an optional slug. The command writes `playgama.zip` and the unpacked `playgama/` directory with relative SDK loaders.

```sh
bun cli/standalone.mjs /absolute/game/index.html /absolute/new-output breakwater
bun test tests/standalone.test.mjs
bash tools/desktop.sh /absolute/game/index.html --check
```

The macOS runner needs Swift and WebKit. Omit `--check` to open a window. Check mode loads the local file in a hidden window, waits for `globalThis.game.state()` and prints its JSON value. The game receives `mauri-pause` events on minimize and restore. This local smoke test covers startup only. Steamworks, Steam Input and store delivery require separate acceptance.

### Local mobile checks

Use trusted self-contained HTML with no network dependencies. These helpers make local test builds only. Each invocation requires a fresh output path.

```sh
bash tools/mobile-android.sh /absolute/game/index.html /absolute/output.apk
bash tools/mobile-ios.sh /absolute/game/index.html /absolute/sim-output
bash tools/mobile-ios.sh /absolute/game/index.html /absolute/sim-run "$BOOTED_SIMULATOR_UDID"
```

Android requires JDK 17 in `JAVA_HOME`, SDK platform 34 and build tools 34.0.0 under `ANDROID_HOME` or `~/Library/Android/sdk`. The package `labs.mauri.localgame` contains an offline WebView and the input page. The helper verifies the APK signature and discards the temporary signing key. A later build uses a different key and cannot update a previous install in place. The helper never installs an APK.

iOS requires Xcode on Apple Silicon. Without a UDID the result is an ad hoc signed arm64 simulator app targeting iOS 17 or later. With a booted simulator UDID the helper installs a separate test app, launches it and captures `game.state()` and a screenshot. It leaves simulator and app lifecycle management to the operator. Neither target proves hardware behavior, store compatibility or platform services.
