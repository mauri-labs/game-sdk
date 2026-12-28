# Launch a game from a host

Run the [example](../tests/launch-example.mjs) from the repository root with Node 24. A synthetic game counts five pebbles. It runs entirely in memory. The example exercises incompatible features, a rejected content type, a valid result and an owner revocation during the next run.

```sh
export DG_AUTO_PUBLISH=0
node tests/launch-example.mjs
```

1. Build a capability list for the installed host. Check the exact game ID, entry, version, execution, format, protocol, profile, features and size with [validateLaunch](launch.mjs). Keep the existing version for an active match. The [revision tests](../tests/launch-revisions.test.mjs) show how a catalogue can withdraw a release and retain a compatible entry.
2. Implement the [session adapter](launch-session.d.mts). Return a grant with an expiry and a revocation signal from the owner. Ask for consent before downloading, respect the abort signal and dispose any late preparation. Only the current generation may finish. On return, revalidate access and restore the host screen even if the launch failed.
3. For an HTML game, bind [createEmbeddedSession](embedded-session.mjs) to the actual frame window, a fresh session ID and an exact HTTPS origin list. Check consent, sequence and message schema. Scores arriving through this channel are for display only. The host is responsible for sandboxing and network policy.
4. For compiled games the [native gate](native/src/launch.rs) takes two JSON byte slices, each limited to 65,536 bytes. Use native execution with data-v1. The gate checks the launch description. The platform adapter still owns consent, identity, lifecycle and cleanup.

## Checks

```sh
node --test tests/launch.test.mjs tests/launch-session.test.mjs tests/embedded-session.test.mjs tests/launch-revisions.test.mjs
cargo test --locked --manifest-path sdk/native/Cargo.toml
```
