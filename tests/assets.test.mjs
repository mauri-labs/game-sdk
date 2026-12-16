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
  score: [{ field: 'letters', order: 'desc' }],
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

function ensureWindow() {
  if (!globalThis.window) globalThis.window = new EventTarget();
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test('dedup in-flight and cache successes; retry after failure', async () => {
  ensureWindow();
  const { createAssets } = await compiled('assets.ts');
  const assets = createAssets();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const p1 = assets.load('tex', 'critical', async () => {
    calls++;
    await gate;
    return 'A';
  });
  const p2 = assets.load('tex', 'demand', async () => {
    calls++;
    return 'B';
  });
  assert.equal(calls, 1);
  assert.equal(assets.stats().tex.status, 'loading');
  release();
  assert.equal(await p1, 'A');
  assert.equal(await p2, 'A');
  assert.equal(await assets.load('tex', 'critical', async () => 'C'), 'A');
  assert.equal(calls, 1);
  assert.equal(assets.stats().tex.status, 'ready');
  assert.equal(assets.stats().tex.phase, 'demand');
  assert.ok(Number.isFinite(assets.stats().tex.durationMs));

  let fails = 0;
  await assert.rejects(
    assets.load('bad', 'critical', async () => {
      fails++;
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(assets.stats().bad.status, 'error');
  assert.equal(
    await assets.load('bad', 'critical', async () => {
      fails++;
      return 'ok';
    }),
    'ok',
  );
  assert.equal(fails, 2);
  assert.equal(assets.stats().bad.status, 'ready');
  assets.dispose();
});

test('background waits for ready + idle; critical/demand immediate; promote pending', async () => {
  ensureWindow();
  const { createAssets } = await compiled('assets.ts');
  const assets = createAssets();
  const idle = [];
  window.requestIdleCallback = (cb) => {
    const id = idle.length + 1;
    idle.push({ id, cb });
    return id;
  };
  window.cancelIdleCallback = (id) => {
    const i = idle.findIndex((x) => x.id === id);
    if (i >= 0) idle.splice(i, 1);
  };

  let bgStarted = false;
  const bg = assets.load('bg', 'background', async () => {
    bgStarted = true;
    return 1;
  });
  assert.equal(bgStarted, false);
  assert.equal(assets.stats().bg.status, 'queued');
  assert.equal(idle.length, 0);

  assets.notifyReady();
  assert.equal(idle.length, 1);
  assert.equal(bgStarted, false);

  let critStarted = false;
  const promoted = assets.load('bg', 'critical', async () => {
    critStarted = true;
    return 2;
  });
  assert.equal(idle.length, 0);
  await tick();
  assert.equal(bgStarted, true);
  assert.equal(critStarted, false);
  assert.equal(await bg, 1);
  assert.equal(await promoted, 1);
  assert.equal(assets.stats().bg.phase, 'critical');

  let demandStarted = false;
  const demand = assets.load('now', 'demand', async () => {
    demandStarted = true;
    return 9;
  });
  await tick();
  assert.equal(demandStarted, true);
  assert.equal(await demand, 9);

  const late = assets.load('late', 'background', async () => 3);
  assert.equal(idle.length, 1);
  idle[0].cb({ didTimeout: false, timeRemaining: () => 10 });
  assert.equal(await late, 3);

  assets.dispose();
  delete window.requestIdleCallback;
  delete window.cancelIdleCallback;
});

test('idle timeout fallback when requestIdleCallback is missing', async () => {
  ensureWindow();
  const { createAssets } = await compiled('assets.ts');
  delete window.requestIdleCallback;
  delete window.cancelIdleCallback;
  const assets = createAssets();
  assets.notifyReady();
  const value = assets.load('fb', 'background', async () => 'x');
  await tick();
  assert.equal(await value, 'x');
  assets.dispose();
});

test('sdk ready/startRun mark once; assets on MauriGames; dispose rejects queued', async () => {
  browser();
  const marks = [];
  const prior = globalThis.performance;
  globalThis.performance = {
    now: () => 1,
    mark(name) {
      marks.push(name);
    },
  };
  globalThis.fixtureAdapter = {
    async init() {},
    event() {},
    active() {},
    load: async () => null,
    save: async () => {},
  };
  const { createSDK } = await compiled('create.ts', true);
  const sdk = createSDK(config);
  assert.equal(typeof sdk.assets.load, 'function');
  assert.equal(typeof sdk.assets.stats, 'function');

  let started = false;
  const queued = sdk.assets.load('q', 'background', async () => {
    started = true;
    return 1;
  });
  sdk.ready();
  sdk.ready();
  assert.deepEqual(marks, ['mauri:ready']);
  sdk.startRun();
  sdk.abandon('restart');
  sdk.startRun();
  assert.deepEqual(marks, ['mauri:ready', 'mauri:first-run']);

  sdk.dispose();
  assert.equal(started, false);
  await assert.rejects(queued, /disposed/);

  globalThis.performance = prior;
});

test('markMauri guards unsupported environments', async () => {
  const { markMauri } = await compiled('assets.ts');
  const prior = globalThis.performance;
  globalThis.performance = undefined;
  markMauri('mauri:ready');
  globalThis.performance = {
    mark() {
      throw new Error('nope');
    },
  };
  markMauri('mauri:first-run');
  globalThis.performance = prior;
});
