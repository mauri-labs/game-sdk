import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve, extname } from "node:path";
import { tmpdir } from "node:os";
import { unzipSync } from "fflate";
import { platform } from "../cli/workspace.mjs";

test("scaffold and import games, package every target and safely sync the portal", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-onboarding-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace.json");
  const portal = join(root, "portal");
  await mkdir(portal);
  await writeFile(workspace, JSON.stringify({ portal: "portal", games: [] }));
  function invoke(args) {
    return spawnSync(
      process.execPath,
      [join(platform, "cli/dg.mjs"), ...args],
      {
        cwd: root,
        env: { ...process.env, DG_WORKSPACE: workspace },
        encoding: "utf8",
        timeout: 120000,
      },
    );
  }
  function dg(...args) {
    const result = invoke(args);
    assert.equal(
      result.status,
      0,
      result.error?.message || result.stderr + result.stdout,
    );
  }
  await Promise.all(
    ["canvas", "react", "phaser"].map((kind) =>
      promisify(execFile)(
        process.execPath,
        [
          join(platform, "cli/dg.mjs"),
          "new",
          kind + "-fixture",
          "--template",
          kind,
        ],
        {
          cwd: root,
          env: { ...process.env, DG_WORKSPACE: workspace },
        },
      ),
    ),
  );
  await previewAndEdit(workspace, root);
  const react = join(root, "games/react-fixture");
  await writeFile(
    join(react, "token.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle r="4" fill="green"/></svg>',
  );
  const component = join(react, "Game.tsx");
  const jsx = await readFile(component, "utf8");
  await writeFile(
    component,
    jsx
      .replace(
        "import { useEffect",
        'import token from "./token.svg";\nimport { useEffect',
      )
      .replace("<h1>", '<img alt="token" src={token}/><h1>'),
  );
  for (const kind of ["static", "vite"]) {
    const dir = join(root, kind + "-fixture");
    await mkdir(dir);
    await writeFile(
      join(dir, "index.html"),
      '<!doctype html><head><title>Fixture</title></head><body><button>Играть</button><script type="module" src="./main.js"></script></body>',
    );
    await writeFile(
      join(dir, "main.js"),
      "const sdk=window.MauriGames;sdk.ready();document.querySelector('button').onclick=()=>{sdk.startRun();sdk.finish({points:1},'completed')};",
    );
    if (kind === "vite")
      await writeFile(join(dir, "vite.config.mjs"), "export default {};");
    dg("add", dir);
    dg("add", dir);
  }
  dg("build", "--all");
  dg("sync", "portal");
  const games = JSON.parse(
    await readFile(join(portal, "lib/generated/catalog.json"), "utf8"),
  );
  assert.equal(games.length, 5);
  assert.equal(
    games.find((g) => g.slug === "react-fixture").frameSrc,
    undefined,
  );
  assert.equal(
    JSON.parse(await readFile(join(root, "out/rules.json"), "utf8")).games
      .length,
    5,
  );
  const registry = await readFile(
    join(portal, "components/generated/games.tsx"),
    "utf8",
  );
  assert.match(registry, /react-fixture/);
  const native = await readFile(
    join(portal, "components/generated/react-fixture/component.js"),
    "utf8",
  );
  const nativeImage = native.match(
    /"(\/games\/react-fixture\/assets\/token-[A-Z0-9]+\.svg)"/,
  )?.[1];
  assert.ok(
    nativeImage,
    "React file imports resolve on the nested portal route",
  );
  assert.match(
    await readFile(join(portal, "public", nativeImage), "utf8"),
    /<svg/,
  );
  for (const g of games) {
    for (const target of ["yandex", "playgama", "crazygames"]) {
      const zip = unzipSync(
        await readFile(
          join(root, "out", g.slug, g.slug + "-" + target + ".zip"),
        ),
      );
      const index = Buffer.from(zip["index.html"]).toString();
      assert.ok(zip["dg-sdk/runtime.js"]);
      assert.ok(zip["dg-sdk/config.js"]);
      assert.ok(
        index.indexOf("dg-sdk/runtime.js") < index.indexOf('type="module"'),
      );
      assert.equal(index.includes('src="/sdk.js"'), target === "yandex");
      assert.equal(
        index.includes("sdk.crazygames.com"),
        target === "crazygames",
      );
      assert.equal(!!zip["playgama-bridge-config.json"], target === "playgama");
      const runtime = Buffer.from(zip["dg-sdk/runtime.js"]).toString();
      assert.doesNotMatch(runtime, /https:\/\/api\.mauri\.one/);
      // Scaffolded fixtures are solo: no Arena match client or social bridge.
      assert.doesNotMatch(runtime, /arena\.protobuf\.v1/);
      assert.doesNotMatch(runtime, /dg:social/);
    }
  }
  const portalSdk = await readFile(
    join(portal, "lib/generated/portal-sdk.js"),
    "utf8",
  );
  assert.match(portalSdk, /arena\.protobuf\.v1/);
  assert.match(portalSdk, /dg:social/);
  if (process.env.MAURI_BROWSER_TEST === "1") await runBrowser(root, t);
  const before = await readFile(join(portal, "lib/generated/catalog.json"));
  // Cover failures happen after compilation, while staging the portal tree.
  const bad = join(root, "static-fixture/game.json"),
    data = JSON.parse(await readFile(bad, "utf8"));
  await writeFile(bad, JSON.stringify({ ...data, cover: "missing.png" }));
  const failed = invoke(["sync", "portal"]);
  assert.notEqual(failed.status, 0);
  assert.deepEqual(
    await readFile(join(portal, "lib/generated/catalog.json")),
    before,
  );
});

async function previewAndEdit(workspace, root) {
  const child = spawn(
    process.execPath,
    [join(platform, "cli/dg.mjs"), "dev", "canvas-fixture"],
    {
      env: { ...process.env, DG_WORKSPACE: workspace, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const exit = once(child, "exit");
  try {
    const urlPattern = /http:\/\/127\.0\.0\.1:\d+\//;
    for (
      let count = 0;
      count < 150 && !urlPattern.test(output) && child.exitCode === null;
      count++
    )
      await delay(100);
    const url = output.match(urlPattern)?.[0];
    assert.ok(url, output);
    assert.match(await (await fetch(url)).text(), /dg-sdk\/runtime.js/);
    await fetch(url + "game.js").then((response) => response.text());
    const source = join(root, "games/canvas-fixture/game.js");
    await writeFile(
      source,
      (await readFile(source, "utf8")) +
        "\nwindow.previewReloadMarker = true;\n",
    );
    let updated = false;
    for (let count = 0; count < 80 && !updated; count++) {
      await delay(100);
      updated = (await (await fetch(url + "game.js")).text()).includes(
        "previewReloadMarker",
      );
    }
    assert.ok(updated, "Preview did not reload game.js: " + output);
  } finally {
    child.kill("SIGTERM");
    await exit;
  }
}

async function runBrowser(root, t) {
  const { chromium } = await import("playwright-core");
  const server = createServer(async (req, res) => {
    try {
      const local = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      );
      const path = resolve(root, "." + local);
      if (!path.startsWith(root + "/")) throw Error("Outside root");
      const types = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".json": "application/json",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      };
      const data = await readFile(path);
      res.setHeader(
        "content-type",
        types[extname(path)] ?? "application/octet-stream",
      );
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const messages = [];
  page.on("pageerror", (e) => messages.push(page.url() + " " + e.stack));
  await page.route("**/sdk.js", (route) => route.abort());
  await page.route("https://**", (route) => route.abort());
  for (const target of ["portal", "yandex", "playgama", "crazygames"]) {
    await page.goto(
      "http://127.0.0.1:" +
        server.address().port +
        "/out/canvas-fixture/" +
        target +
        "/index.html",
    );
    await page.locator("button").click({ clickCount: 3 });
    await page.waitForFunction(() => window.MauriGames?.best?.points === 3);
    assert.match(await page.locator("p").textContent(), /Три огня/);
  }
  for (const slug of [
    "react-fixture",
    "phaser-fixture",
    "static-fixture",
    "vite-fixture",
  ]) {
    await page.goto(
      "http://127.0.0.1:" +
        server.address().port +
        "/out/" +
        slug +
        "/portal/index.html",
    );
    if (slug === "phaser-fixture") {
      await page.waitForSelector("canvas");
      await page.waitForTimeout(350);
      for (let i = 0; i < 3; i++) await page.keyboard.press("Space");
    } else if (slug === "react-fixture") {
      for (let i = 0; i < 3; i++) await page.locator("button").click();
      assert.ok(
        await page
          .locator("img")
          .evaluate((img) => img.complete && img.naturalWidth > 0),
      );
    } else await page.locator("button").click();
    await page.waitForFunction(() => !!window.MauriGames?.best);
  }
  assert.deepEqual(messages, []);
}
