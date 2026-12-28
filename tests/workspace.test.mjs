import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildGames, syncPortal } from "../cli/build.mjs";
import {
  exists,
  getWorkspace,
  readGame,
} from "../cli/workspace.mjs";

async function workspaceRoot(config) {
  // getWorkspace realpaths the config file; match that on macOS (/var → /private/var).
  const root = await realpath(await mkdtemp(join(tmpdir(), "dg-workspace-")));
  const file = join(root, "workspace.json");
  await writeFile(file, JSON.stringify(config) + "\n");
  return { root, file };
}

function withWorkspaceEnv(file, fn) {
  const previous = process.env.DG_WORKSPACE;
  process.env.DG_WORKSPACE = file;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (previous === undefined) delete process.env.DG_WORKSPACE;
      else process.env.DG_WORKSPACE = previous;
    });
}

function gameManifest(overrides = {}) {
  return {
    slug: "solo-pack",
    title: "Solo Pack",
    genre: "Аркады",
    description: "Fixture for standalone packaging.",
    controls: "Click.",
    build: "1.0.0",
    rulesVersion: "1",
    score: [{ field: "points", order: "desc" }],
    source: { kind: "static" },
    ...overrides,
  };
}

async function staticGame(root, slug = "solo-pack") {
  const folder = join(root, "games", slug);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "game.json"), JSON.stringify(gameManifest({ slug })) + "\n");
  await writeFile(
    join(folder, "index.html"),
    '<!doctype html><head><title>Fixture</title></head><body><button>Play</button><script type="module" src="./main.js"></script></body>',
  );
  await writeFile(
    join(folder, "main.js"),
    "const sdk=window.MauriGames;sdk.ready();",
  );
  return folder;
}

test("getWorkspace allows absent portal and rejects blank values", async (t) => {
  const absent = await workspaceRoot({ games: [] });
  t.after(() => rm(absent.root, { recursive: true, force: true }));
  await withWorkspaceEnv(absent.file, async () => {
    const ws = await getWorkspace();
    assert.equal(ws.portal, undefined);
    assert.equal(ws.root, absent.root);
    assert.equal(ws.out, resolve(absent.root, "out"));
  });

  for (const portal of ["", "   ", null, 1, {}]) {
    const bad = await workspaceRoot({ portal, games: [] });
    t.after(() => rm(bad.root, { recursive: true, force: true }));
    await withWorkspaceEnv(bad.file, async () => {
      await assert.rejects(getWorkspace, /Invalid workspace\.json/);
    });
  }

  const withPortal = await workspaceRoot({ portal: "web", games: [] });
  t.after(() => rm(withPortal.root, { recursive: true, force: true }));
  await withWorkspaceEnv(withPortal.file, async () => {
    const ws = await getWorkspace();
    assert.equal(ws.portal, resolve(withPortal.root, "web"));
  });
});

test("readGame accepts optional social boolean and rejects other types", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mauri-social-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "game");
  await mkdir(folder);
  await writeFile(
    join(folder, "index.html"),
    "<!doctype html><title>g</title><body></body>",
  );

  await writeFile(join(folder, "game.json"), JSON.stringify(gameManifest()) + "\n");
  const plain = await readGame(folder);
  assert.equal(plain.social, undefined);

  await writeFile(
    join(folder, "game.json"),
    JSON.stringify(gameManifest({ social: true })) + "\n",
  );
  assert.equal((await readGame(folder)).social, true);

  await writeFile(
    join(folder, "game.json"),
    JSON.stringify(gameManifest({ social: false })) + "\n",
  );
  assert.equal((await readGame(folder)).social, false);

  for (const social of ["yes", 1, null, {}]) {
    await writeFile(
      join(folder, "game.json"),
      JSON.stringify(gameManifest({ social })) + "\n",
    );
    await assert.rejects(readGame(folder), /social must be a boolean/);
  }
});

test("syncPortal fails before build or writes when portal is missing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-sync-guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "out");
  const ws = { root, out, portal: undefined, config: { games: [] } };
  await assert.rejects(syncPortal(ws, []), /Portal destination is not configured/);
  assert.equal(await exists(out), false);
  assert.deepEqual(await readdir(root), []);
});

test("standalone workspace builds an external target without portal", async (t) => {
  const { root, file } = await workspaceRoot({ games: ["games/solo-pack"] });
  t.after(() => rm(root, { recursive: true, force: true }));
  await staticGame(root);
  await withWorkspaceEnv(file, async () => {
    const ws = await getWorkspace();
    assert.equal(ws.portal, undefined);
    const game = await readGame(join(root, "games/solo-pack"));
    await buildGames(ws, [game], [game], "yandex");
    assert.equal(await exists(join(ws.out, "solo-pack", "yandex", "index.html")), true);
    assert.equal(await exists(join(ws.out, "solo-pack", "solo-pack-yandex.zip")), true);
    assert.equal(await exists(join(root, "web")), false);
  });
});
