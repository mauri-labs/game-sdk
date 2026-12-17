import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode } from '@mauri-labs/multiplayer-sdk/msgpack';
import { createMultiplayer, createSocial } from '../sdk/multiplayer.js';
import { runtimeConfig } from '../cli/workspace.mjs';
const context = {
  matchId: 'm',
  ticket: 't',
  role: 0,
  wsUrl: 'wss://example.org/ws/m',
};
function msgpackResponse(value, headers = {}) {
  const bytes = encode(value);
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        return headers[String(name).toLowerCase()] ?? null;
      },
    },
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}
test('lobby keeps private membership separate from share URL, refreshes and rematches', async () => {
  const seen = [];
  const mp = createMultiplayer({
    game: 'pong',
    inviteBase: 'https://example.org/play/pong',
    pollMs: 1,
    request: async (body) => {
      seen.push(body);
      if (body.action === 'cancel') return { status: 'cancelled' };
      return {
        status: body.action === 'create' ? 'waiting' : 'matched',
        code: body.action === 'rematch' ? 'NEXT' : 'ROOM',
        member: 'private',
        context,
      };
    },
  });
  await mp.createRoom((code) => assert.equal(code, 'ROOM'));
  assert.equal(mp.inviteURL(), 'https://example.org/play/pong?room=ROOM');
  assert.deepEqual(await mp.refreshContext(), context);
  await mp.rematch();
  assert.match(mp.inviteURL(), /NEXT$/);
  await mp.cancel();
  assert.deepEqual(
    seen.map((x) => x.action),
    ['create', 'poll', 'poll', 'rematch', 'cancel'],
  );
  assert.equal(seen[1].member, 'private');
  assert.throws(() => mp.inviteURL());
});
test('cancel interrupts polling and an unavailable social host exposes no actions', async () => {
  const mp = createMultiplayer({
    game: 'pong',
    pollMs: 1,
    request: async () => ({ status: 'waiting', code: 'X', member: 'Y' }),
  });
  await assert.rejects(
    mp.findMatch(() => mp.cancel()),
    { name: 'AbortError' },
  );
  const social = createSocial();
  assert.deepEqual(await social.capabilities(), []);
  social.registerSocial(async (action, data) => [action, data]);
  assert.deepEqual(await social.openProfile('25'), [
    'openProfile',
    { playerId: '25' },
  ]);
});
test('external runtime receives public lobby configuration only', () => {
  const c = runtimeConfig(
    {
      slug: 'pong',
      multiplayer: {
        origin: 'https://example.org',
        component: 'private.wasm',
        bots: true,
      },
    },
    'portal',
  );
  assert.equal(c.multiplayer.bots, true);
  assert.equal(c.multiplayer.component, undefined);
});
test('quiz size applies only to matchmaking and new rooms', async () => {
  const seen = [];
  const { multiplayer } = runtimeConfig({slug:'quiz', multiplayer:{maxSeats:8}}, 'portal');
  assert.equal(multiplayer.maxSeats, 8);
  const mp = createMultiplayer({
    game: 'quiz', ...multiplayer,
    request: async body => {
      seen.push(body);
      return { status:'matched', code:'ROOM', member:'member', context };
    },
  });
  await mp.createRoom(undefined, 8);
  await mp.findMatch(undefined, 4);
  await mp.findMatch();
  await mp.playBot();
  await mp.join('ROOM');
  await mp.rematch();
  assert.deepEqual(seen.map(x => x.seats), [8, 4, 2, undefined, undefined, undefined]);
  for (const count of [1, 9, 2.5, '3'])
    await assert.rejects(mp.createRoom(undefined, count), RangeError);
  assert.equal(seen.length, 6);
});
test('duel preference is optional and applies only to new matches', async () => {
  const seen = [];
  const { multiplayer } = runtimeConfig({
    slug: 'tic-tac-toe', multiplayer: { firstSeatLabels: ['Х', 'О'] },
  }, 'portal');
  const mp = createMultiplayer({
    game: 'tic-tac-toe', ...multiplayer,
    request: async body => {
      seen.push(body);
      return { status: 'matched', code: 'ROOM', member: 'member', context };
    },
  });
  await mp.createRoom(undefined, 2, 0);
  await mp.findMatch(undefined, 2, 1);
  await mp.playBot(1);
  await mp.playBot();
  await mp.join('ROOM');
  await assert.rejects(mp.playBot(2), RangeError);
  assert.deepEqual(seen.map(x => x.firstSeat), [0, 1, 1, undefined, undefined]);
});
test('lobby fetch uses msgpack request and response bodies', async () => {
  let seen;
  const mp = createMultiplayer({
    game: 'pong',
    origin: 'https://arena.example',
    inviteBase: 'https://example.org/play/pong',
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init };
      assert.equal(init.headers['Content-Type'], 'application/msgpack');
      assert.ok(init.body instanceof Uint8Array);
      assert.deepEqual(decode(init.body), {
        game: 'pong',
        action: 'join',
        code: 'ROOM',
      });
      return msgpackResponse({
        status: 'matched',
        code: 'ROOM',
        member: 'private',
        context,
      });
    },
  });
  assert.deepEqual(await mp.join('ROOM'), context);
  assert.equal(seen.url, 'https://arena.example/lobby');
  assert.equal(seen.init.method, 'POST');
  assert.equal(mp.inviteURL(), 'https://example.org/play/pong?room=ROOM');
});
test('lobby rejects msgpack responses larger than 1 MiB', async () => {
  const oversized = new Uint8Array(1024 * 1024 + 1);
  const mp = createMultiplayer({
    game: 'pong',
    origin: 'https://arena.example',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => oversized.buffer,
    }),
  });
  await assert.rejects(mp.join('ROOM'), /Lobby response too large/);
  const declared = createMultiplayer({
    game: 'pong',
    origin: 'https://arena.example',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: {
        get(name) {
          return String(name).toLowerCase() === 'content-length'
            ? String(1024 * 1024 + 1)
            : null;
        },
      },
      arrayBuffer: async () => {
        throw new Error('should not read body');
      },
    }),
  });
  await assert.rejects(declared.join('ROOM'), /Lobby response too large/);
});
