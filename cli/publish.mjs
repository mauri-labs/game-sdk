import { isDeepStrictEqual } from "node:util";
import { connect, outputHashes, promote } from "./publish-vercel.mjs";

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readGame } from "./workspace.mjs";
import { buildGames } from "./build.mjs";
import { cdnLauncher } from "./cdn-launcher.mjs";
import { inventory } from "./publish-inventory.mjs";
import { uploadR2 } from "./publish-r2.mjs";
import { verifyCDN } from "./publish-verify.mjs";

const read = (p) => readFile(p, "utf8");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const version = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,74}$/;
const validSlug = /^[a-z][a-z0-9-]{0,63}$/;

export async function prepare(workspace, site, selected, out) {
  if (
    !selected.length ||
    selected.some((s) => !validSlug.test(s) || !site.slugs.includes(s))
  )
    throw Error("Expected a game listed in publication config");
  const packages = await site.build({
    workspace,
    selected,
    out,
    readGame,
    buildGames,
  });
  const plan = new Map();
  for (const slug of selected) {
    if (!Object.hasOwn(packages, slug))
      throw Error("Missing package for " + slug);
    const { dir, build, card } = packages[slug];
    const { files, hash } = await inventory(dir);
    const config = await read(join(dir, "dg-sdk/config.js"));
    const game = JSON.parse(
      config.match(/^\s*window\.DG_CONFIG\s*=\s*(\{.*\});?\s*$/s)?.[1] ??
        "null",
    );
    if (files.length >= 1000)
      throw Error("Too many files for R2 publication: " + slug);
    if (
      game?.slug !== slug ||
      game.target !== "portal" ||
      game.build !== build ||
      !version.test(build)
    )
      throw Error("Wrong game, platform or build for " + slug);
    if (card.cover && !files.some((f) => f.path === card.cover))
      throw Error("Missing cover for " + slug);
    const html = await read(join(dir, "index.html"));
    const release = build + "-" + hash.slice(0, 16);
    cdnLauncher(html, site.cdn + "/" + slug + "/" + release + "/");
    plan.set(slug, {
      files,
      html,
      record: { build, release, hash, entry: sha(html), card },
    });
    console.log(slug, release, files.length + " files");
  }
  return plan;
}

export async function transfer(site, slug, item, run) {
  const { files, record } = item;
  const prefix = slug + "/" + record.release + "/";
  const result = await uploadR2({ bucket: site.bucket, prefix, files, run });
  const { count, bytes } = await verifyCDN({
    base: site.cdn + "/" + prefix,
    origin: site.origin,
    files,
  });
  console.log(
    prefix,
    result.uploaded +
      " uploaded, " +
      result.skipped +
      " reused, " +
      count +
      " verified, " +
      bytes +
      " bytes",
  );
  return result;
}

async function get(url, origin) {
  const r = await fetch(url, {
    headers: { Origin: origin },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (r.status !== 200) throw Error(url + " returned " + r.status);
  return r.text();
}

export function merge(site, previous, plan) {
  if (
    previous.schema !== 1 ||
    !previous.games ||
    new Set(site.slugs).size !== site.slugs.length ||
    Object.keys(previous.games).some((s) => !site.slugs.includes(s))
  )
    throw Error(
      "Check the publication manifest. Refusing to remove existing games.",
    );
  const games = {};
  for (const slug of site.slugs) {
    const old = previous.games[slug];
    const next = plan.get(slug)?.record;
    const record =
      next && old?.hash === next.hash
        ? { ...next, release: old.release }
        : (next ?? old);
    if (
      !validSlug.test(slug) ||
      !record ||
      !version.test(record.build) ||
      ![record.build, record.build + "-" + record.hash.slice(0, 16)].includes(
        record.release,
      ) ||
      ![record.hash, record.entry].every((s) => /^[a-f0-9]{64}$/.test(s))
    )
      throw Error("Missing or invalid release for " + slug);
    games[slug] = record;
  }
  return games;
}

export async function stage(site, output, games, plan, load = get) {
  const base = join(output, "static");
  for (const [slug, record] of Object.entries(games)) {
    const url = site.cdn + "/" + slug + "/" + record.release + "/";
    const html =
      plan.get(slug)?.html ?? (await load(url + "index.html", site.origin));
    if (sha(html) !== record.entry)
      throw Error("Unexpected entry HTML for " + slug);
    const dir = join(base, "games", slug);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "index.html"), cdnLauncher(html, url));
  }
  await site.render({ output, games });
  await writeFile(
    join(base, "releases.json"),
    JSON.stringify({ schema: 1, games }) + "\n",
  );
  return outputHashes(output);
}

// Auto release requires an increase of the numeric triplet. Channel changes
// and same-version content fixes are explicit publications.
export function newer(candidate, current) {
  const parse = (s) => /^(\d+)\.(\d+)\.(\d+)(?:[-+][a-zA-Z0-9.-]+)?$/.exec(s);
  const a = parse(candidate),
    b = parse(current);
  if (!a || !b) throw Error("Automatic publication expects major.minor.patch");
  for (let n = 1; n <= 3; n++) {
    const delta = BigInt(a[n]) - BigInt(b[n]);
    if (delta !== 0n) return delta > 0n;
  }
  return false;
}

export async function publish(
  workspace,
  slug,
  check,
  updated = false,
  open = connect,
) {
  if (!workspace.config.publication)
    throw Error("Set publication in workspace.json first");
  const site = await import(
    pathToFileURL(resolve(workspace.root, workspace.config.publication))
  );
  const folder = await mkdtemp(join(tmpdir(), "dg-release-"));
  try {
    let selected = slug ? [slug] : site.slugs;
    const build = () =>
      prepare(workspace, site, selected, join(folder, "build"));
    if (check) {
      await build();
      return;
    }
    const manifest = await get(site.origin + "/releases.json", site.origin);
    const previous = JSON.parse(manifest);
    if (updated) {
      const versions = await site.versions({ workspace, selected, readGame });
      selected = selected.filter((s) =>
        newer(versions[s], previous.games[s]?.build),
      );
      if (!selected.length) {
        console.log("No higher game versions. Skipping publication.");
        return;
      }
    }
    const plan = await build();
    if (updated) {
      for (const [key, item] of plan) {
        if (!newer(item.record.build, previous.games[key].build))
          throw Error("Version changed while building " + key);
      }
    }
    const cwd = join(folder, "deploy");
    await mkdir(cwd);
    const cloud = await open(site, cwd);
    const before = await cloud.inspect();
    const current = await cloud.hashes(before);
    if (
      createHash("sha1").update(manifest).digest("hex") !==
      current["static/releases.json"]
    )
      throw Error("Live release manifest differs from Vercel");
    const games = merge(site, previous, plan);
    const output = join(cwd, ".vercel/output");
    const expected = await stage(site, output, games, plan);
    for (const [key, item] of plan) {
      if (previous.games[key]?.hash === item.record.hash) continue;
      await transfer(site, key, item, cloud.cf);
    }
    if (isDeepStrictEqual(current, expected)) {
      console.log("Already current. No deployment needed.");
      return;
    }
    await promote(cloud, before, expected);
    if (
      (await get(site.origin + "/releases.json", site.origin)) !==
      (await read(join(output, "static/releases.json")))
    )
      throw Error("Live publication manifest differs after promotion");
    console.log("Published", site.origin);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
