import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { packageStandalone } from "../cli/standalone.mjs";
import { exists } from "../cli/workspace.mjs";

const fixtureHtml =
  "<!doctype html><html><head><title>Solo</title></head><body>" +
  "<button>Play</button>" +
  "<script>" +
  "const sdk=window.MauriGames;" +
  "sdk.initialized.then(()=>{sdk.ready();});" +
  "document.querySelector('button').onclick=()=>{" +
  "sdk.startRun();sdk.finish({points:1},'completed');" +
  "};" +
  "</script></body></html>";

async function writeInput(root, name = "game.html") {
  const path = join(root, name);
  await writeFile(path, fixtureHtml);
  return path;
}

test("packageStandalone builds Playgama ZIP and unpacked solo loaders", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-standalone-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await writeInput(root);
  const out = join(root, "dist");

  const result = await packageStandalone(input, out);
  assert.equal(result.slug, "breakwater");
  assert.equal(result.zip, join(out, "playgama.zip"));
  assert.equal(result.dir, join(out, "playgama"));

  assert.equal(await exists(join(out, "playgama.zip")), true);
  assert.equal(await exists(join(out, "playgama", "index.html")), true);
  assert.equal(
    await exists(join(out, "playgama", "dg-sdk", "playgama-bridge.js")),
    true,
  );
  assert.equal(
    await exists(join(out, "playgama", "dg-sdk", "runtime.js")),
    true,
  );
  assert.equal(
    await exists(join(out, "playgama", "playgama-bridge-config.json")),
    true,
  );

  const index = await readFile(join(out, "playgama", "index.html"), "utf8");
  assert.match(index, /src="\.\/dg-sdk\/playgama-bridge\.js"/);
  assert.match(index, /src="\.\/dg-sdk\/config\.js"/);
  assert.match(index, /src="\.\/dg-sdk\/runtime\.js"/);
  assert.doesNotMatch(index, /src=["']https?:\/\//i);

  const config = await readFile(
    join(out, "playgama", "dg-sdk", "config.js"),
    "utf8",
  );
  assert.doesNotMatch(config, /\bmultiplayer\b/);
  assert.match(config, /"target":"playgama"/);
  assert.match(config, /"slug":"breakwater"/);

  const runtime = await readFile(
    join(out, "playgama", "dg-sdk", "runtime.js"),
    "utf8",
  );
  assert.doesNotMatch(runtime, /arena\.protobuf\.v1/);
  assert.doesNotMatch(runtime, /dg:social/);

  const zip = unzipSync(await readFile(join(out, "playgama.zip")));
  assert.ok(zip["index.html"]);
  assert.ok(zip["dg-sdk/runtime.js"]);
  assert.ok(zip["dg-sdk/playgama-bridge.js"]);
  assert.ok(zip["playgama-bridge-config.json"]);
  const zipIndex = Buffer.from(zip["index.html"]).toString();
  assert.match(zipIndex, /src="\.\/dg-sdk\/playgama-bridge\.js"/);
});

test("packageStandalone accepts a custom slug", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-standalone-slug-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await writeInput(root);
  const out = join(root, "out");
  const result = await packageStandalone(input, out, "tidepool");
  assert.equal(result.slug, "tidepool");
  const config = await readFile(
    join(out, "playgama", "dg-sdk", "config.js"),
    "utf8",
  );
  assert.match(config, /"slug":"tidepool"/);
});

test("packageStandalone rejects HTML without MauriGames", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-standalone-bad-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "plain.html");
  await writeFile(input, "<!doctype html><title>x</title><body></body>");
  await assert.rejects(
    packageStandalone(input, join(root, "out")),
    /window\.MauriGames/,
  );
});

test("packageStandalone rejects invalid slug", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-standalone-slugbad-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await writeInput(root);
  await assert.rejects(
    packageStandalone(input, join(root, "out"), "Bad_Slug"),
    /slug/i,
  );
});
