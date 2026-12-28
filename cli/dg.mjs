#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import lockfile from "proper-lockfile";
import { getWorkspace, getGames } from "./workspace.mjs";
import { create, add } from "./templates.mjs";
import { buildGames, syncPortal } from "./build.mjs";
import { prepareImages } from "./images.mjs";
import { dev } from "./dev.mjs";

const usage = `dg init
dg new <slug> --template canvas|phaser|react
dg add <directory> [--slug name]
dg dev <slug> [--target portal|yandex|playgama|crazygames] [--port 5173]
dg build <slug>|--all [--target portal|yandex|playgama|crazygames]
dg publish <slug>|--all [--check|--updated]
dg images <slug> [--compare|--check]
dg sync portal`;

async function main() {
  const {
    positionals: [command, arg, ...extra],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      template: { type: "string", default: "canvas" },
      target: { type: "string" },
      all: { type: "boolean" },
      check: { type: "boolean" },
      updated: { type: "boolean" },
      compare: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      slug: { type: "string" },
      port: { type: "string" },
    },
  });
  if (!command || values.help) {
    console.log(usage);
    return;
  }
  if (extra.length || (values.updated && (command !== "publish" || values.check))) throw new Error(usage);
  if (command === "init" && !arg) {
    await writeFile(process.env.DG_WORKSPACE ?? "workspace.json",
      JSON.stringify({ portal: "portal", games: [] }, null, 2) + "\n", { flag: "wx" });
    return;
  }
  let ws = await getWorkspace();
  // Protect manifest registration and directory swaps across independent CLI invocations.
  const lockDir = resolve(ws.root, ".dg-work");
  await mkdir(lockDir, { recursive: true });
  const release =
    command === "dev"
      ? undefined
      : await lockfile.lock(lockDir, {
          stale: 30000,
          retries: { retries: 60, minTimeout: 100, maxTimeout: 1000 },
          lockfilePath: resolve(lockDir, "command.lock"),
        });
  try {
    // Another command may have registered games while this one waited for the lock.
    if (release) ws = await getWorkspace();
    if (command === "new" && arg) return await create(ws, arg, values.template);
    if (command === "add" && arg)
      return await add(ws, resolve(arg), values.slug);
    if (command === "publish") {
      if (!!arg === !!values.all || values.target || values.compare || values.slug || values.port)
        throw new Error(usage);
      const { publish } = await import("./publish.mjs");
      return await publish(ws, arg, values.check, values.updated);
    }
    const games = await getGames(ws);
    if (command === "images") {
      const game = games.find(g => g.slug === arg);
      if (!game || !game.source.images?.length || (values.compare && values.check))
        throw new Error("Expected one game with source.images and at most one image mode");
      return await prepareImages(game, { compare: !!values.compare, check: !!values.check });
    }
    if (command === "sync" && arg === "portal")
      return await syncPortal(ws, games);
    if (command === "build" && !!arg !== !!values.all) {
      const selected = values.all ? games : games.filter((g) => g.slug === arg);
      if (!selected.length) throw new Error("No registered game: " + arg);
      return await buildGames(ws, games, selected, values.target ?? "all");
    }
    if (command === "dev" && arg) {
      const game = games.find((g) => g.slug === arg);
      if (!game) throw new Error("No registered game: " + arg);
      if (values.target === "all")
        throw new Error("dev accepts one target at a time");
      const port = values.port === undefined ? undefined : Number(values.port);
      if (
        port !== undefined &&
        (!Number.isInteger(port) || port < 0 || port > 65535)
      )
        throw new Error("Invalid port");
      return await dev(ws, game, values.target ?? "portal", port);
    }
    throw new Error(usage);
  } finally {
    if (release) await release();
  }
}

main().catch((error) => {
  console.error("dg: " + error.message);
  process.exitCode = 1;
});
