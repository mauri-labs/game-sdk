import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as inventoryModule from "../cli/publish-inventory.mjs";
import { inventory } from "../cli/publish-inventory.mjs";

const HASH_VERSION = "dg-publish-inventory-v1";

function digest(algo, bytes) {
  return createHash(algo).update(bytes).digest("hex");
}

function expectedHash(files) {
  const hash = createHash("sha256");
  hash.update(HASH_VERSION + "\n");
  for (const file of files) hash.update(file.path + "\0" + file.sha256 + "\n");
  return hash.digest("hex");
}

async function fixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "dg-publish-inventory-")),
  );
  await mkdir(join(root, "dg-sdk"), { recursive: true });
  await mkdir(join(root, "assets"), { recursive: true });
  const files = {
    "index.html": "<!doctype html><title>Portal</title>\n",
    "dg-sdk/config.js": 'window.DG_CONFIG = {"target":"portal"};\n',
    "dg-sdk/runtime.js": "window.MauriGames = {};\n",
    "game.js": "export default 1;\n",
    "style.css": "body{margin:0}\n",
    "assets/hero.webp": "webp-bytes",
    "assets/theme.mp3": "mp3-bytes",
    "assets/click.wav": "wav-bytes",
    "assets/pack.bin": "bin-bytes",
    "assets/atlas.pkr": "pkr-bytes",
    "assets/scene.glb": "glb-bytes",
    "assets/core.wasm": "wasm-bytes",
    "assets/readme.md": "# notes\n",
    "assets/info.txt": "info\n",
    "assets/boot.mjs": "export {}\n",
    "assets/font.woff2": "woff2-bytes",
    "favicon.ico": "ico-bytes",
  };
  for (const [rel, contents] of Object.entries(files))
    await writeFile(join(root, rel), contents);
  return { root, files };
}

test("exports only the named inventory function", () => {
  assert.deepEqual(Object.keys(inventoryModule), ["inventory"]);
  assert.equal(typeof inventory, "function");
});

test("inventories a portal build with POSIX paths, hashes and content types", async (t) => {
  const { root, files } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  const result = await inventory(root);
  const paths = result.files.map((file) => file.path);
  assert.deepEqual(paths, [...paths].sort());
  assert.ok(paths.includes("index.html"));
  assert.ok(paths.includes("dg-sdk/config.js"));
  assert.equal(result.files.length, Object.keys(files).length);

  const byPath = Object.fromEntries(
    result.files.map((file) => [file.path, file]),
  );
  for (const [rel, contents] of Object.entries(files)) {
    const bytes = Buffer.from(contents);
    const entry = byPath[rel];
    assert.equal(entry.path, rel);
    assert.equal(entry.absolute, join(root, rel));
    assert.equal(entry.size, bytes.byteLength);
    assert.equal(entry.md5, digest("md5", bytes));
    assert.equal(entry.sha256, digest("sha256", bytes));
    assert.equal(entry.path.includes("\\"), false);
  }

  assert.equal(byPath["index.html"].contentType, "text/html");
  assert.equal(byPath["dg-sdk/config.js"].contentType, "text/javascript");
  assert.equal(byPath["game.js"].contentType, "text/javascript");
  assert.equal(byPath["assets/boot.mjs"].contentType, "text/javascript");
  assert.equal(byPath["style.css"].contentType, "text/css");
  assert.equal(byPath["assets/core.wasm"].contentType, "application/wasm");
  assert.equal(byPath["assets/hero.webp"].contentType, "image/webp");
  assert.equal(byPath["assets/theme.mp3"].contentType, "audio/mpeg");
  assert.equal(byPath["assets/click.wav"].contentType, "audio/wav");
  assert.equal(byPath["assets/scene.glb"].contentType, "model/gltf-binary");
  assert.equal(byPath["assets/font.woff2"].contentType, "font/woff2");
  assert.equal(byPath["favicon.ico"].contentType, "image/x-icon");
  assert.equal(byPath["assets/readme.md"].contentType, "text/markdown");
  assert.equal(byPath["assets/info.txt"].contentType, "text/plain");
  assert.equal(
    byPath["assets/pack.bin"].contentType,
    "application/octet-stream",
  );
  assert.equal(
    byPath["assets/atlas.pkr"].contentType,
    "application/octet-stream",
  );

  assert.match(result.hash, /^[0-9a-f]{64}$/);
  assert.equal(result.hash, expectedHash(result.files));
});

test("hash is deterministic, version-safe and independent of root location", async (t) => {
  const first = await fixture();
  const second = await fixture();
  t.after(() => rm(first.root, { recursive: true, force: true }));
  t.after(() => rm(second.root, { recursive: true, force: true }));

  const a = await inventory(first.root);
  const again = await inventory(first.root);
  const b = await inventory(second.root);
  assert.equal(a.hash, again.hash);
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.files[0].absolute, b.files[0].absolute);

  await writeFile(join(first.root, "game.js"), "export default 2;\n");
  const changed = await inventory(first.root);
  assert.notEqual(changed.hash, a.hash);
});

test("rejects missing required portal files", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "dg-publish-inventory-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "index.html"), "<!doctype html>");
  await assert.rejects(() => inventory(root), /dg-sdk\/config\.js/);

  await mkdir(join(root, "dg-sdk"));
  await writeFile(join(root, "dg-sdk/config.js"), "window.DG_CONFIG={};\n");
  await rm(join(root, "index.html"));
  await writeFile(join(root, "game.js"), "export default 1;\n");
  await assert.rejects(() => inventory(root), /index\.html/);
});

test("rejects symlinks, hidden paths, secrets and unsupported extensions", async (t) => {
  const { root } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  await symlink(join(root, "index.html"), join(root, "alias.html"));
  await assert.rejects(() => inventory(root), /[Ss]ymlink/);
  await rm(join(root, "alias.html"));

  await writeFile(join(root, ".hidden.js"), "nope\n");
  await assert.rejects(() => inventory(root), /[Hh]idden/);
  await rm(join(root, ".hidden.js"));

  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".git/config"), "x\n");
  await assert.rejects(() => inventory(root), /[Hh]idden/);
  await rm(join(root, ".git"), { recursive: true, force: true });

  await writeFile(join(root, "credentials.json"), "{}\n");
  await assert.rejects(() => inventory(root), /[Ss]ecret/);
  await rm(join(root, "credentials.json"));

  await writeFile(join(root, "assets/app.exe"), "MZ");
  await assert.rejects(() => inventory(root), /[Uu]nsupported/);
  await rm(join(root, "assets/app.exe"));
});

test("rejects unsafe URL characters in paths", async (t) => {
  const { root } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(join(root, "assets/bad name.png"), "x");
  await assert.rejects(() => inventory(root), /[Uu]nsafe/);
  await rm(join(root, "assets/bad name.png"));

  await writeFile(join(root, "assets/query?.js"), "x");
  await assert.rejects(() => inventory(root), /[Uu]nsafe/);
});

test("rejects files larger than 300MB without loading them", async (t) => {
  const { root } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const huge = join(root, "assets/huge.bin");
  const handle = await open(huge, "w");
  try {
    await handle.truncate(300 * 1024 * 1024 + 1);
  } finally {
    await handle.close();
  }
  await assert.rejects(() => inventory(root), /300MB/);
});

test("rejects a symlink root and a missing directory", async (t) => {
  const { root } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const link = root + "-link";
  await symlink(root, link);
  t.after(() => rm(link, { force: true }));
  await assert.rejects(() => inventory(link), /[Ss]ymlink/);
  await assert.rejects(
    () => inventory(join(root, "missing")),
    /not found|directory/,
  );
});
