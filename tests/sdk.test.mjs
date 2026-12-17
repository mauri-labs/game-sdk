import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function compiled(entry, fake = false) {
  const { outputFiles } = await build({
    entryPoints: [new URL('../sdk/' + entry, import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    write: false,
    plugins: fake
      ? [
          {
            name: 'test-adapter',
            setup(builder) {
              builder.onResolve({ filter: /^@dg\/adapter$/ }, () => ({
                path: 'adapter',
                namespace: 'fixture',
              }));
              builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
                contents:
                  'export const makeAdapter=()=>globalThis.fixtureAdapter;',
              }));
            },
          },
        ]
      : [],
  });
  return import(
    'data:text/javascript;base64,' +
      Buffer.from(outputFiles[0].contents).toString('base64')
  );
}
const config = {
  target: 'portal',
  slug: 'plane',
  build: '1',
  rulesVersion: '1',
  score: [
    { field: 'letters', order: 'desc' },
    { field: 'metres', order: 'desc' },
  ],
};
function browser() {
  globalThis.window = new EventTarget();
  globalThis.parent = window;
  globalThis.document = new EventTarget();
  globalThis.location = new URL('https://example.test');
  globalThis.localStorage = globalThis.sessionStorage = {
    getItem() {
      throw Error('private');
    },
    setItem() {
      throw Error('private');
    },
  };
}
test('active time, one result, offline local best, assists and interrupted replay', async () => {
  browser();
  const events = [],
    active = [],
    saves = [];
  globalThis.fixtureAdapter = {
    async init() {},
    event: (e) => events.push(e),
    active: (v) => active.push(v),
    load: async () => null,
    save: async (s) => {
      saves.push(s);
    },
  };
  const { createSDK } = await compiled('create.ts', true);
  const sdk = createSDK(config);
  sdk.ready();
  sdk.ready();
  sdk.startRun();
  sdk.pause('help');
  sdk.pause('hidden');
  sdk.resume('help');
  sdk.resume('hidden');
  assert.equal(sdk.finish({ letters: 1, metres: 100 }, 'roof'), true);
  assert.equal(sdk.finish({ letters: 7, metres: 0 }, 'roof'), false);
  sdk.startRun();
  sdk.setAssisted();
  sdk.finish({ letters: 50, metres: 0 }, 'roof');
  sdk.startRun();
  sdk.abandon('restart');
  sdk.abandon('exit');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sdk.best, { letters: 1, metres: 100 });
  assert.deepEqual(active, [
    true,
    false,
    true,
    false,
    true,
    false,
    true,
    false,
  ]);
  assert.equal(events.filter((e) => e.kind === 'game_opened').length, 1);
  assert.equal(events.filter((e) => e.kind === 'game_ready').length, 1);
  assert.deepEqual(
    events.filter((e) => e.kind === 'run_ended').map((e) => [e.reason, e.mode]),
    [
      ['roof', 'default'],
      ['roof', 'training'],
      ['restart', 'default'],
    ],
  );
  assert.ok(saves.length);
  assert.equal(typeof sdk.social?.capabilities, 'function');
  assert.equal(typeof sdk.multiplayer?.openLobby, 'function');
  sdk.dispose();
});
test('compound and ascending records and deterministic fixed step stop', async () => {
  const { better, stepper } = await compiled('protocol.ts');
  assert.ok(
    better(
      { letters: 2, metres: 0 },
      { letters: 1, metres: 500 },
      config.score,
    ),
  );
  assert.ok(
    !better(
      { letters: 1, metres: 500 },
      { letters: 1, metres: 500 },
      config.score,
    ),
  );
  assert.ok(!better({ letters: 1 }, null, config.score));
  assert.ok(
    better({ moves: 8 }, { moves: 9 }, [{ field: 'moves', order: 'asc' }]),
  );
  const sim = stepper(1 / 60, 0.1);
  let n = 0;
  sim.advance(0.5, () => {
    n++;
  });
  assert.equal(n, 6);
  sim.reset();
  sim.advance(0.1, () => {
    n++;
    return false;
  });
  assert.equal(n, 7);
});
test('reward only on vendor confirmation; duplicate callbacks do not grant twice', async () => {
  browser();
  let callbacks;
  window.YaGames = {
    init: async () => ({
      adv: {
        showRewardedVideo: (v) => {
          callbacks = v.callbacks;
        },
      },
    }),
  };
  const { makeAdapter } = await compiled('adapters/yandex.ts');
  const adapter = makeAdapter(config);
  await adapter.init({ pause() {}, mute() {} });
  const cancelled = adapter.ad(true);
  callbacks.onClose();
  callbacks.onRewarded();
  assert.equal(await cancelled, false);
  const rewarded = adapter.ad(true);
  callbacks.onRewarded();
  callbacks.onRewarded();
  callbacks.onClose();
  callbacks.onError();
  assert.equal(await rewarded, true);
});
test('CrazyGames Basic Launch sends gameplay lifecycle while ads and ranking are unavailable', async () => {
  browser();
  const calls = [];
  window.CrazyGames = {
    SDK: {
      init: async () => {},
      game: {
        loadingStart: () => calls.push('loading'),
        loadingStop: () => calls.push('ready'),
        gameplayStart: () => calls.push('start'),
        gameplayStop: () => calls.push('stop'),
      },
    },
  };
  const { makeAdapter } = await compiled('adapters/crazygames.ts');
  const adapter = makeAdapter({ ...config, enableAds: false });
  await adapter.init({ mute() {}, pause() {} });
  adapter.event({ kind: 'game_ready' });
  adapter.active(true);
  adapter.active(false);
  assert.deepEqual(calls, ['loading', 'ready', 'start', 'stop']);
  assert.equal(adapter.canReward(), false);
  assert.equal(await adapter.ad(true), false);
  await adapter.rank(99);
});

test('a pending cloud read preserves a better cloud record and prevents a lower rank submission', async () => {
  browser();
  const ranks = [],
    writes = [];
  let read;
  const remote = new Promise((resolve) => {
    read = resolve;
  });
  globalThis.fixtureAdapter = {
    async init() {},
    event() {},
    active() {},
    load: () => remote,
    save: async (score) => {
      writes.push(score);
    },
    rank: async (score) => {
      ranks.push(score);
    },
  };
  const { createSDK } = await compiled('create.ts', true);
  const sdk = createSDK({ ...config, leaderboard: 'letters' });
  sdk.importBest({ letters: 1, metres: 100 });
  sdk.startRun();
  sdk.finish({ letters: 2, metres: 50 }, 'roof');
  read({ letters: 5, metres: 8 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(sdk.best, { letters: 5, metres: 8 });
  assert.deepEqual(writes, []);
  assert.deepEqual(ranks, []);
  sdk.startRun();
  sdk.finish({ letters: 6, metres: 0 }, 'roof');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(writes, [{ letters: 6, metres: 0 }]);
  assert.deepEqual(ranks, [6]);
  sdk.dispose();
});

test('graphics is lazy, scoped to the game and disposed with its SDK', async () => {
  browser();
  globalThis.fixtureAdapter = { async init() {}, event() {}, load: async () => null };
  const keys = [];
  globalThis.localStorage = {getItem(key) { keys.push(key); return null; },setItem() {}};
  globalThis.location = new URL('https://example.test/?profile=mobile');
  const {createSDK} = await compiled('create.ts', true);
  const sdk = createSDK(config);
  const key = 'dg.graphics.plane.v1.mobile';
  assert(!keys.includes(key));
  const profile = sdk.graphics;
  assert.equal(profile,sdk.graphics);
  assert(keys.includes(key));
  assert.equal(profile.mode,'auto');
  profile.setMode('high');
  const full = profile.dimensions(390,844,3);
  profile.setMode('low');
  assert(profile.dimensions(390,844,3)[0] < full[0]);
  assert.equal(profile.frame(0),null);
  assert.equal(profile.frame(600).tier,0);
  profile.pause();
  assert.equal(profile.frame(1300),null);
  sdk.dispose();
  assert.equal(profile.frame(1900),null);
});

test('Playgama credits once on confirmation even while paused, never on cancellation', async () => {
  browser();
  const listeners = new Map();
  const bus = {
    on: (name, fn) => listeners.set(name, fn),
    off: (name) => listeners.delete(name),
  };
  window.bridge = {
    initialize: async () => {},
    platform: { ...bus, isAudioEnabled: true, sendMessage() {} },
    advertisement: { ...bus, isRewardedSupported: true, showRewarded() {} },
    storage: { get: async () => null },
    analytics: { send() {} },
  };
  const cfg = { ...config, target: 'playgama' };
  const { makeAdapter } = await compiled('adapters/playgama.ts');
  globalThis.fixtureAdapter = makeAdapter(cfg);
  const { createSDK } = await compiled('create.ts', true);
  const sdk = createSDK(cfg);
  await new Promise(resolve => setImmediate(resolve));
  const mute = [];
  sdk.onMute(v => mute.push(v));
  const result = sdk.rewarded();
  const signal = listeners.get('rewarded_state_changed');
  listeners.get('pause_state_changed')(true);
  listeners.get('audio_state_changed')(false);
  signal('rewarded');
  signal('rewarded');
  assert.equal(await result, true);
  assert.equal(mute.at(-1), true);
  listeners.get('pause_state_changed')(false);
  listeners.get('audio_state_changed')(true);
  assert.equal(mute.at(-1), false);
  for (const end of ['closed', 'failed']) {
    const cancelled = sdk.rewarded();
    listeners.get('rewarded_state_changed')(end);
    assert.equal(await cancelled, false);
  }
  sdk.dispose();
});

test('game data waits for platform initialization and uses the platform adapter', async () => {
  browser();
  let finishInit;
  const calls = [];
  globalThis.fixtureAdapter = {
    init: () => new Promise(resolve => { finishInit = resolve; }),
    event() {}, active() {}, load: async () => null, save: async () => {},
    language: () => 'es',
    loadData: async key => { calls.push(['load', key]); return { coins: 7 }; },
    saveData: async (key, value) => { calls.push(['save', key, value]); },
  };
  const { createSDK } = await compiled('create.ts', true);
  const sdk = createSDK(config);
  const loaded = sdk.loadData('profile');
  await Promise.resolve();
  assert.deepEqual(calls, []);
  finishInit();
  assert.deepEqual(await loaded, { coins: 7 });
  assert.equal(sdk.language, 'es');
  await sdk.saveData('profile', { coins: 8 });
  assert.deepEqual(calls, [['load', 'dg_data_plane_profile'], ['save', 'dg_data_plane_profile', { coins: 8 }]]);
  sdk.dispose();
});

test('failed platform initialization does not write game data to a fallback store', async () => {
  browser();
  let writes = 0;
  globalThis.fixtureAdapter = {
    init: async () => { throw Error('offline'); },
    event() {}, active() {}, load: async () => null, save: async () => {},
    saveData: async () => { writes++; },
  };
  const { createSDK } = await compiled('create.ts', true);
  const sdk = createSDK(config);
  await assert.rejects(sdk.saveData('profile', { coins: 5 }), /offline/);
  assert.equal(writes, 0);
  sdk.dispose();
});
test('Playgama batches game data and record operations within one turn', async () => {
  browser();
  const calls = [];
  window.bridge = { initialize: async () => {}, platform: { on() {} }, storage: {
    get: async keys => { calls.push(keys); return [42, null]; },
    set: async (keys, values) => calls.push([keys, values]),
  }};
  const { makeAdapter } = await compiled('adapters/playgama.ts');
  const adapter = makeAdapter(config);
  await adapter.init({ pause() {}, mute() {} });
  assert.deepEqual(await Promise.all([adapter.loadData('coins'), adapter.load()]), [42, null]);
  await Promise.all([adapter.saveData('coins', 43), adapter.save({ stars: 2 })]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], [calls[0], [43, { stars: 2 }]]);
});
test('bundled multiplayer posts and reads application/msgpack on /lobby', async () => {
  const { encode, decode } = await import('@mauri-labs/multiplayer-sdk/msgpack');
  const { createMultiplayer } = await compiled('multiplayer.js');
  const context = {
    matchId: 'm',
    ticket: 't',
    role: 0,
    wsUrl: 'wss://example.org/ws/m',
  };
  const mp = createMultiplayer({
    game: 'plane',
    origin: 'https://arena.example',
    fetchImpl: async (_url, init) => {
      assert.equal(init.headers['Content-Type'], 'application/msgpack');
      assert.deepEqual(decode(init.body), {
        game: 'plane',
        action: 'bot',
      });
      const bytes = encode({
        status: 'matched',
        code: 'ROOM',
        member: 'seat',
        context,
      });
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () =>
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
    },
  });
  assert.deepEqual(await mp.playBot(), context);
});
