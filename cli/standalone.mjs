#!/usr/bin/env node
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGames } from "./build.mjs";
import {
  checkSlug,
  exists,
  json,
  readGame,
} from "./workspace.mjs";

const usage =
  "Usage: node cli/standalone.mjs INPUT_HTML NEW_OUT_DIR [slug]\n" +
  "Default slug: breakwater";

function soloManifest(slug) {
  return {
    slug,
    title: slug,
    status: "draft",
    genre: "Аркады",
    description: slug,
    controls: "Управление описано внутри игры.",
    build: "1.0.0",
    rulesVersion: "1",
    score: [{ field: "points", order: "desc" }],
    source: { kind: "static" },
  };
}

async function validatePlaygamaPack(dir) {
  const index = await readFile(join(dir, "index.html"), "utf8");
  for (const src of [
    "./dg-sdk/playgama-bridge.js",
    "./dg-sdk/config.js",
    "./dg-sdk/runtime.js",
  ]) {
    if (!index.includes('src="' + src + '"'))
      throw new Error("Packaged HTML missing relative loader " + src);
  }
  if (/src=["']https?:\/\//i.test(index))
    throw new Error("Packaged HTML must not load absolute http(s) scripts");
  for (const path of [
    "playgama-bridge-config.json",
    "dg-sdk/playgama-bridge.js",
    "dg-sdk/config.js",
    "dg-sdk/runtime.js",
  ]) {
    if (!(await exists(join(dir, path))))
      throw new Error("Missing packaged file: " + path);
  }
  const config = await readFile(join(dir, "dg-sdk/config.js"), "utf8");
  if (/\bmultiplayer\b/.test(config))
    throw new Error("Packaged config includes multiplayer");
  const runtime = await readFile(join(dir, "dg-sdk/runtime.js"), "utf8");
  if (/arena\.protobuf\.v1/.test(runtime) || /dg:social/.test(runtime))
    throw new Error("Packaged runtime is not the solo profile");
}

/**
 * Package one self-contained HTML game (window.MauriGames) as a Playgama ZIP
 * via the existing build pipeline. Writes NEW_OUT_DIR/playgama.zip and
 * NEW_OUT_DIR/playgama/ (unpacked index + loaders). Does not publish.
 */
export async function packageStandalone(inputHtml, outDir, slug = "breakwater") {
  slug = checkSlug(slug ?? "breakwater");
  const htmlPath = resolve(inputHtml);
  const destRoot = resolve(outDir);
  if (!(await exists(htmlPath)))
    throw new Error("Input HTML not found: " + htmlPath);
  const html = await readFile(htmlPath, "utf8");
  if (!/\bMauriGames\b/.test(html))
    throw new Error("Input HTML must use window.MauriGames");

  const root = await mkdtemp(join(tmpdir(), "dg-standalone-"));
  try {
    const gameFolder = join(root, "games", slug);
    await mkdir(gameFolder, { recursive: true });
    await writeFile(join(gameFolder, "index.html"), html);
    await writeFile(join(gameFolder, "game.json"), json(soloManifest(slug)));
    const ws = {
      file: join(root, "workspace.json"),
      root,
      config: { games: ["games/" + slug] },
      portal: undefined,
      out: join(root, "out"),
    };
    await writeFile(ws.file, json(ws.config));
    const game = await readGame(gameFolder);
    if (game.multiplayer)
      throw new Error("Standalone packaging requires a solo game");
    await buildGames(ws, [game], [game], "playgama");

    const packed = join(ws.out, slug, "playgama");
    const zipSrc = join(ws.out, slug, slug + "-playgama.zip");
    await validatePlaygamaPack(packed);
    if (!(await exists(zipSrc)))
      throw new Error("Build did not produce a Playgama ZIP");

    await mkdir(destRoot, { recursive: true });
    const unpacked = join(destRoot, "playgama");
    const zipDest = join(destRoot, "playgama.zip");
    await rm(unpacked, { recursive: true, force: true });
    await cp(packed, unpacked, { recursive: true });
    await cp(zipSrc, zipDest);
    await validatePlaygamaPack(unpacked);

    console.log("Packaged " + slug + " → " + zipDest);
    console.log("Unpacked " + unpacked);
    return { slug, zip: zipDest, dir: unpacked };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function main() {
  const [, , input, out, slug] = process.argv;
  if (!input || !out || process.argv.length > 5) throw new Error(usage);
  await packageStandalone(input, out, slug);
}

const entry = process.argv[1] && resolve(process.argv[1]);
if (entry && fileURLToPath(import.meta.url) === entry) {
  main().catch((error) => {
    console.error("standalone: " + error.message);
    process.exitCode = 1;
  });
}
