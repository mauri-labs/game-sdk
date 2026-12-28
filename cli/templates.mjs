import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  checkSlug,
  exists,
  getGames,
  json,
  platform,
  readGame,
  recordGame,
  writeAtomic,
} from "./workspace.mjs";

function manifest(slug, kind) {
  return {
    slug,
    title: slug,
    status: "draft",
    genre: "Аркады",
    description: "Соберите три огня за одну партию.",
    controls: "Нажмите на огонь мышью, касанием или клавишей пробела.",
    build: "1.0.0",
    rulesVersion: "1",
    score: [{ field: "points", order: "desc" }],
    source: kind === "react" ? { kind, entry: "Game.tsx" } : { kind },
  };
}

export async function add(workspace, folder, slugOverride) {
  folder = await realpath(resolve(folder));
  let created = false;
  if (!(await exists(join(folder, "game.json")))) {
    const slug = checkSlug(slugOverride ?? basename(folder));
    const names = await readdir(folder);
    const pkg = names.includes("package.json")
      ? JSON.parse(await readFile(join(folder, "package.json"), "utf8"))
      : {};
    const vite =
      names.some((n) => /^vite\.config\./.test(n)) ||
      !!pkg.devDependencies?.vite ||
      !!pkg.dependencies?.vite;
    let sourceRoot;
    if (!names.includes("index.html")) {
      if (!(await exists(join(folder, "dist/index.html"))))
        throw new Error(
          "Cannot find index.html or dist/index.html in " + folder,
        );
      sourceRoot = "dist";
    }
    if ((await getGames(workspace)).some((g) => g.slug === slug))
      throw new Error("Slug is already in use: " + slug);
    const data = manifest(slug, vite && !sourceRoot ? "vite" : "static");
    data.description = slug;
    data.controls = "Управление описано внутри игры.";
    if (sourceRoot) data.source.root = sourceRoot;
    await writeFile(join(folder, "game.json"), json(data), { flag: "wx" });
    created = true;
  }
  const game = await readGame(folder);
  const match = (await getGames(workspace)).find((g) => g.slug === game.slug);
  if (match && match.folder !== folder)
    throw new Error("Slug is already in use: " + game.slug);
  await recordGame(workspace, folder);
  console.log(game.slug + (created ? ": game.json created." : ": registered."));
  console.log(
    "Call ready() after loading, startRun() on the first action and finish(score, reason) at the result. Review game.json before releasing.",
  );
}

export async function create(workspace, slug, template) {
  checkSlug(slug);
  if (!["canvas", "react", "phaser"].includes(template))
    throw new Error("Choose --template canvas, react or phaser.");
  const folder = resolve(workspace.root, "games", slug);
  if (
    (await exists(folder)) ||
    (await getGames(workspace)).some((g) => g.slug === slug)
  )
    throw new Error("Game exists: " + slug);
  await mkdir(dirname(folder), { recursive: true });
  const stage = await mkdtemp(join(dirname(folder), ".new-"));
  try {
    await cp(resolve(platform, "templates", template), stage, {
      recursive: true,
      filter: (source) => basename(source) !== "node_modules",
    });
    if (template === "phaser") {
      await promisify(execFile)(process.execPath, ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: stage });
    }
    await cp(resolve(platform, "sdk/global.d.ts"), join(stage, "dg-sdk.d.ts"));
    const kind = { react: "react", canvas: "static", phaser: "vite" }[template];
    const data = manifest(slug, kind);
    data.source.types = "dg-sdk.d.ts";
    await writeAtomic(join(stage, "game.json"), json(data));
    await rename(stage, folder);
    try {
      await recordGame(workspace, folder);
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  console.log("Created " + folder);
}
