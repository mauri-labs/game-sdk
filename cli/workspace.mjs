import {
  access,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export const platform = fileURLToPath(new URL("../", import.meta.url));
export const targets = ["portal", "yandex", "playgama", "crazygames"];
export const exists = async (path) =>
  access(path).then(
    () => true,
    () => false,
  );
export const readJSON = async (path) =>
  JSON.parse(await readFile(path, "utf8"));
export const json = (value) => JSON.stringify(value, null, 2) + "\n";

export async function writeAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export function checkSlug(slug) {
  if (typeof slug !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(slug)) {
    throw new Error(
      "Game slug must start with a letter and contain only a–z, 0–9 or hyphens.",
    );
  }
  return slug;
}

export async function getWorkspace() {
  const file = await realpath(
    resolve(process.env.DG_WORKSPACE ?? "workspace.json"),
  );
  const root = dirname(file);
  const config = await readJSON(file);
  if (!Array.isArray(config.games)) throw new Error("Invalid workspace.json");
  let portal;
  if (config.portal !== undefined) {
    if (typeof config.portal !== "string" || !config.portal.trim())
      throw new Error("Invalid workspace.json");
    portal = resolve(root, config.portal);
  }
  return {
    file,
    root,
    config,
    portal,
    out: resolve(root, "out"),
  };
}

export async function readGame(folder) {
  folder = await realpath(folder);
  const game = await readJSON(resolve(folder, "game.json"));
  checkSlug(game.slug);
  for (const name of [
    "title",
    "genre",
    "description",
    "controls",
    "build",
    "rulesVersion",
  ]) {
    if (typeof game[name] !== "string" || !game[name].trim())
      throw new Error(game.slug + ": missing " + name);
  }
  if (game.status !== undefined && game.status !== "published" && game.status !== "draft")
    throw new Error(game.slug + ": status must be published or draft");
  game.status = game.status === "draft" ? "draft" : "published";
  if (game.social !== undefined && typeof game.social !== "boolean")
    throw new Error(game.slug + ": social must be a boolean");
  if (!["react", "vite", "static"].includes(game.source?.kind))
    throw new Error(game.slug + ": unknown source.kind");
  const labelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,95}$/;
  if (!labelPattern.test(game.rulesVersion) || !labelPattern.test(game.build))
    throw new Error(game.slug + ": invalid build or rules version");
  const keys = new Set();
  const fieldPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
  if (
    !Array.isArray(game.score) ||
    !game.score.length ||
    game.score.length > 12
  )
    throw new Error(
      game.slug + ": specify between one and twelve score fields",
    );
  for (const { field, order } of game.score) {
    if (
      typeof field !== "string" ||
      !fieldPattern.test(field) ||
      keys.has(field) ||
      !["asc", "desc"].includes(order)
    ) {
      throw new Error(game.slug + ": invalid score field or order");
    }
    keys.add(field);
  }
  if (
    game.leaderboard !== undefined &&
    (typeof game.leaderboard !== "string" || !game.leaderboard.trim())
  )
    throw new Error(game.slug + ": leaderboard must name a board");
  const metrics = game.metrics ?? [];
  if (!Array.isArray(metrics) || metrics.length > 24)
    throw new Error(game.slug + ": invalid metrics");
  for (const field of metrics) {
    if (
      typeof field !== "string" ||
      !fieldPattern.test(field) ||
      keys.has(field)
    )
      throw new Error(game.slug + ": invalid or duplicate metric " + field);
    keys.add(field);
  }
  const src = await realpath(resolve(folder, game.source.root ?? "."));
  const entry = resolve(src, game.source.entry ?? "index.html");
  if (!(await exists(entry)))
    throw new Error(game.slug + ": missing entry " + entry);
  return { ...game, folder, src, entry };
}

export async function getGames(workspace) {
  const games = await Promise.all(
    workspace.config.games.map((p) => readGame(resolve(workspace.root, p))),
  );
  if (new Set(games.map((g) => g.slug)).size !== games.length)
    throw new Error("Duplicate game slug in workspace");
  return games;
}

export function runtimeConfig(game, target) {
  const options = game.platforms?.[target] ?? {};
  const leaderboard =
    target === "portal" ? undefined : (options.leaderboard ?? game.leaderboard);
  return {
    slug: game.slug,
    ...(game.multiplayer ? {multiplayer:{
      hosting:game.multiplayer.hosting ?? "hosted",
      bots:!!game.multiplayer.bots,
      latencyProfile:game.multiplayer.latencyProfile,
      firstSeatLabels:game.multiplayer.firstSeatLabels,
      maxSeats:game.multiplayer.maxSeats ?? 2,
      spectators:!!game.multiplayer.spectators,
      origin:process.env.MAURI_LOBBY_ORIGIN ?? options.lobbyOrigin ?? game.multiplayer.origin,
      inviteBase:options.inviteBase ?? game.multiplayer.inviteBase
    }} : {}),
    target,
    build: game.build,
    rulesVersion: game.rulesVersion,
    score: game.score,
    metrics: game.metrics ?? [],
    leaderboard,
    enableLeaderboard:
      !!leaderboard && (options.enableLeaderboard ?? target !== "crazygames"),
    enableAds:
      target !== "portal" && (options.enableAds ?? target !== "crazygames"),
    metricaId: target === "yandex" ? options.metricaId : undefined,
    leaderboardEncryptionKey:
      target === "crazygames" ? options.leaderboardEncryptionKey : undefined,
    apiOrigin: target === "portal" ? options.apiOrigin : undefined,
  };
}

export function catalog(games) {
  return { games: games.map(({slug, title, type, genre}) => ({slug, title, type: type ?? genre})) };
}

export function rules(games) {
  return {
    games: games.map(({ slug, rulesVersion, score, metrics = [] }) => ({
      slug,
      rulesVersion,
      score,
      metrics,
    })),
  };
}

export function recordGame(workspace, folder) {
  const rel = relative(workspace.root, folder).split(sep).join("/");
  if (!workspace.config.games.includes(rel)) workspace.config.games.push(rel);
  return writeAtomic(workspace.file, json(workspace.config));
}
