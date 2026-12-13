
## Release policy

Until the first Mauri portal beta, use pinned Git revisions for development. Keep existing releases. Do not publish new public packages or create release tags that trigger publication. Source changes, tests and ordinary commits may continue. Keep this project independently buildable and verify affected consumer contracts.

Consume the pinned mauri-labs/multiplayer-sdk client directly. Keep portal
identity, social actions, packaging and host integrations in Game SDK.
