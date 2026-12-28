import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { build as bundle } from "esbuild";
import { build as viteBuild } from "vite";
import { prepareImages } from "./images.mjs";
import { zipSync } from "fflate";
import {
  exists,
  catalog,
  json,
  platform,
  rules,
  runtimeConfig,
  targets,
  writeAtomic,
} from "./workspace.mjs";
import { sizeLog, sizeReport } from "./size-report.mjs";

const require = createRequire(import.meta.url);
const browser = {
  bundle: true,
  platform: "browser",
  target: "es2020",
  jsx: "automatic",
  minify: true,
  logLevel: "warning",
  legalComments: "eof",
  nodePaths: [resolve(platform, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
};
const loaders = {
  ".woff": "file",
  ".woff2": "file",
  ".png": "file",
  ".webp": "file",
  ".svg": "file",
  ".jpg": "file",
  ".jpeg": "file",
  ".gif": "file",
  ".mp3": "file",
};
const exclude = new Set([
  "node_modules",
  "out",
  ".dg-work",
  "tests",
  "game.json",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "workspace.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);
const sdkBundles = new Map();
const sdkProfiles = new Set(["solo", "social", "match"]);

export function clearSDKCache() {
  sdkBundles.clear();
}

/** @param {{ multiplayer?: unknown, social?: unknown }} [game] */
export function resolveSDKProfile(game, native = false) {
  if (native) return "match";
  if (game?.multiplayer) return "match";
  if (game?.social === true) return "social";
  return "solo";
}

/** Exact esbuild options used by sdkFile (production path leaves metafile off). */
export async function sdkBuildOptions(target, native = false, profile = "match") {
  if (!sdkProfiles.has(profile))
    throw new Error("Unknown SDK profile: " + profile);
  if (native) profile = "match";
  const includeSocial = profile !== "solo";
  const includeMatch = profile === "match";
  const license = await readFile(resolve(platform, "sdk/engine/LICENSE"), "utf8");
  return {
    ...browser,
    charset: "utf8",
    banner: { js: "/*! Mauri Engine adaptive profiles\n" + license + "*/" },
    entryPoints: [
      resolve(platform, "sdk", native ? "create.ts" : "bootstrap.ts"),
    ],
    alias: {
      "@dg/adapter": resolve(platform, "sdk/adapters", target + ".ts"),
    },
    define: {
      ...browser.define,
      __MAURI_FEATURE_SOCIAL__: includeSocial ? "true" : "false",
      __MAURI_FEATURE_MATCH__: includeMatch ? "true" : "false",
    },
    format: native ? "esm" : "iife",
    write: false,
  };
}

export async function sdkFile(target, native = false, profile = "match") {
  if (!sdkProfiles.has(profile))
    throw new Error("Unknown SDK profile: " + profile);
  if (native) profile = "match";
  const key = target + ":" + native + ":" + profile;
  if (!sdkBundles.has(key)) {
    sdkBundles.set(
      key,
      bundle(await sdkBuildOptions(target, native, profile)).then(
        (result) => result.outputFiles[0].contents,
      ),
    );
  }
  return sdkBundles.get(key);
}

// Parsed imports can be fully tree-shaken. Only count bytes actually shipped.
export function retainedInputs(metafile) {
  return Object.entries(Object.values(metafile.outputs)[0].inputs)
    .filter(([, info]) => info.bytesInOutput > 0)
    .map(([file]) => file)
    .sort();
}

/** Opt-in metafile inspection; does not touch the sdkFile cache or shipped output. */
export async function inspectSDKFile(target, native = false, profile = "match") {
  const result = await bundle({
    ...(await sdkBuildOptions(target, native, profile)),
    metafile: true,
  });
  const contents = result.outputFiles[0].contents;
  return {
    bytes: contents.byteLength,
    gzip: gzipSync(contents, { level: 9 }).byteLength,
    inputs: retainedInputs(result.metafile),
  };
}

async function staticFiles(game, dest) {
  await cp(game.src, dest, {
    recursive: true,
    filter: (path) => {
      const name = path.split(sep).at(-1);
      return (
        !relative(game.src, path) ||
        (!name.startsWith(".") && !name.endsWith(".d.ts") && !exclude.has(name))
      );
    },
  });
}

const shellCSS = `
html,body,#dg-game {width:100%;height:100%;margin:0}
*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif}
button{font:inherit;color:inherit;cursor:pointer}button:disabled{opacity:.5;cursor:default}
button:focus-visible,[tabindex]:focus-visible{outline:3px solid #c3482a;outline-offset:4px}
.table-actions button{display:inline-flex;gap:.5em;align-items:center;border:0;background:#edece6;color:#222423}
.table-actions button[data-variant=ghost]{background:transparent}
`;

function htmlText(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function reactFiles(game, dest, native) {
  const imported = game.source.export ?? "default";
  if (!/^[$A-Za-z_][$\w]*$/.test(imported))
    throw new Error("Invalid component export: " + imported);
  const source =
    "export {" +
    imported +
    " as default} from " +
    JSON.stringify(game.entry) +
    ";\n" +
    (game.source.styles ?? [])
      .map((s) => "import " + JSON.stringify(resolve(game.src, s)) + ";")
      .join("\n");
  const config = {
    ...browser,
    format: "esm",
    loader: loaders,
    assetNames: "assets/[name]-[hash]",
    external: ["react", "react-dom", "react/*", "react-dom/*"],
    absWorkingDir: game.src,
    stdin: {
      contents: source,
      resolveDir: game.src,
      loader: "tsx",
      sourcefile: "component.tsx",
    },
    outfile: join(native, "component.js"),
  };
  const tsconfig = join(game.src, "tsconfig.json");
  if (await exists(tsconfig)) config.tsconfig = tsconfig;
  await bundle(config);
  await bundle({
    ...browser,
    format: "esm",
    stdin: {
      contents:
        'import {createRoot} from "react-dom/client"; import {createElement} from "react"; import Component from ' +
        JSON.stringify(join(native, "component.js")) +
        '; createRoot(document.getElementById("dg-game")).render(createElement(Component,{sdk:window.MauriGames}));',
      resolveDir: platform,
      loader: "js",
    },
    outfile: join(dest, "game.js"),
  });
  await cp(native, dest, {
    recursive: true,
    filter: (p) => !p.endsWith("component.js"),
  });
  // Native components render under the portal's route. Imported media there use
  // the game's public directory, while standalone bundles retain relative URLs.
  if (await exists(join(native, "assets")))
    await bundle({ ...config, publicPath: "/games/" + game.slug + "/" });
  const css = (await exists(join(dest, "component.css")))
    ? '<link rel="stylesheet" href="./component.css">'
    : "";
  await writeFile(
    join(dest, "index.html"),
    '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>' +
      htmlText(game.title) +
      "</title><style>" +
      shellCSS +
      "</style>" +
      css +
      '</head><body><div id="dg-game"></div><script type="module" src="./game.js"></script></body></html>',
  );
}

async function compile(game, base, native) {
  if (game.source.images?.length) await prepareImages(game, { check: true });
  if (game.source.types) {
    const path = resolve(game.folder, game.source.types);
    if (!path.startsWith(game.folder + sep) || !path.endsWith(".d.ts"))
      throw new Error(
        game.slug + ": source.types must be a declaration inside the project",
      );
    const types = await readFile(resolve(platform, "sdk/global.d.ts"), "utf8");
    if (!(await exists(path)) || (await readFile(path, "utf8")) !== types)
      await writeAtomic(path, types);
  }
  await mkdir(base, { recursive: true });
  if (game.source.kind === "react") {
    await mkdir(native, { recursive: true });
    await reactFiles(game, base, native);
  } else if (game.source.kind === "static") {
    await staticFiles(game, base);
  } else {
    const aliases = {};
    // A scaffold can run from any workspace. Existing projects keep their own dependencies.
    try {
      createRequire(join(game.src, "package.json")).resolve("phaser");
    } catch {
      aliases.phaser = require.resolve("phaser");
    }
    await viteBuild({
      root: game.src,
      base: "./",
      resolve: { alias: aliases },
      logLevel: "warn",
      build: {
        outDir: base,
        emptyOutDir: true,
        sourcemap: false,
        rollupOptions: { input: game.entry },
      },
    });
  }
  if (!(await exists(join(base, "index.html"))))
    throw new Error(
      game.slug + ": the build must produce index.html in its root",
    );
  for (const path of game.licenses ?? []) {
    await cp(
      resolve(game.src, path),
      join(base, "licenses", path.split("/").at(-1)),
      { recursive: true },
    );
  }
}

async function archives(dir) {
  const result = {};
  async function walk(root) {
    for (const item of (await readdir(root, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name, "en"),
    )) {
      const path = join(root, item.name);
      if (item.isDirectory()) await walk(path);
      else if (item.isFile())
        result[relative(dir, path).split(sep).join("/")] = new Uint8Array(
          await readFile(path),
        );
      else throw new Error("Unsupported archive member: " + item.name);
    }
  }
  await walk(dir);
  return zipSync(result, { level: 6, mtime: new Date(2000, 0, 1) });
}

async function pack(game, base, dest, target) {
  await cp(base, dest, { recursive: true });
  const config = runtimeConfig(game, target);
  const sdkDir = join(dest, "dg-sdk");
  if (await exists(sdkDir))
    throw new Error("dg-sdk/ is reserved for the platform adapter");
  await mkdir(sdkDir);
  const boot = [];
  if (target === "yandex") boot.push('<script src="/sdk.js"></script>');
  if (target === "crazygames")
    boot.push(
      '<script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>',
    );
  if (target === "playgama") {
    const bridge = dirname(
      require.resolve("@playgama/bridge/dist/playgama-bridge.js"),
    );
    await cp(
      join(bridge, "playgama-bridge.js"),
      join(sdkDir, "playgama-bridge.js"),
    );
    await cp(
      resolve(bridge, "../LICENSE"),
      join(sdkDir, "PLAYGAMA-LICENSE.txt"),
    );
    const bridgeConfig = {
      ...(config.leaderboard
        ? { leaderboards: [{ id: config.leaderboard }] }
        : {}),
      ...game.playgama,
    };
    await writeFile(
      join(dest, "playgama-bridge-config.json"),
      json(bridgeConfig),
    );
    boot.push('<script src="./dg-sdk/playgama-bridge.js"></script>');
  }
  boot.push('<script src="./dg-sdk/config.js"></script>');
  boot.push('<script src="./dg-sdk/runtime.js"></script>');
  let configScript = "window.DG_CONFIG = " + JSON.stringify(config) + ";\n";
  if (
    target === "yandex" &&
    Number.isSafeInteger(config.metricaId) &&
    config.metricaId > 0
  ) {
    configScript +=
      "window.ym=window.ym||function(){(ym.a=ym.a||[]).push(arguments)};ym.l=Date.now();\n" +
      'const dgCounter=document.createElement("script");dgCounter.async=true;dgCounter.src="https://mc.yandex.ru/metrika/tag.js";document.head.append(dgCounter);\n' +
      "ym(" +
      config.metricaId +
      ',"init",{clickmap:false,trackLinks:false,webvisor:false});\n';
  }
  await writeFile(join(sdkDir, "config.js"), configScript);
  await writeFile(
    join(sdkDir, "runtime.js"),
    await sdkFile(target, false, resolveSDKProfile(game)),
  );
  const index = join(dest, "index.html");
  const html = await readFile(index, "utf8");
  const tags = boot.join("\n");
  const withHead = /<head(?:\s[^>]*)?>/i;
  const withHTML = /<html(?:\s[^>]*)?>/i;
  let prepared = withHead.test(html)
    ? html.replace(withHead, (m) => m + "\n" + tags + "\n")
    : withHTML.test(html)
      ? html.replace(withHTML, (m) => m + "<head>" + tags + "</head>")
      : html.replace(
          /^(\s*<!doctype[^>]*>)?/i,
          (m) => m + "<head>" + tags + "</head>",
        );
  if (target === "playgama") {
    // Defer Vite's module graph until Bridge has initialized; the platform owns
    // the loading screen while the document itself stays hidden.
    const modules = [];
    prepared = prepared.replace(/<script\s+type="module"([^>]*?)src="([^"]+)"([^>]*)><\/script>/gi,
      (_tag, _before, src) => { modules.push(src); return ""; });
    if (modules.length) {
      const launch = `Promise.all([window.MauriGames.initialized, document.readyState === 'loading' ? new Promise(r => document.addEventListener('DOMContentLoaded', r, {once:true})) : Promise.resolve()]).then(async () => { document.documentElement.classList.remove('dg-platform-loading'); window.MauriGames.loadingProgress(0); ${modules.map(src => `await import(new URL(${JSON.stringify(src)}, document.baseURI).href);`).join(' ')} });`;
      await writeFile(join(sdkDir, "launch.js"), launch);
      prepared = prepared.replace(/<html(\s|>)/i, '<html class="dg-platform-loading"$1');
      prepared = prepared.replace(/<head(?:\s[^>]*)?>/i, m => m + '<style>.dg-platform-loading body{visibility:hidden}</style>');
      prepared = prepared.replace(/<\/body>/i, '<script type="module" src="./dg-sdk/launch.js"></script></body>');
    }
  }
  await writeFile(index, prepared);
}

export async function swapAll(entries, backupRoot) {
  const installed = [],
    saved = [];
  try {
    for (const [src, to] of entries) {
      await mkdir(dirname(to), { recursive: true });
      if (await exists(to)) {
        const backup = join(backupRoot, "backup-" + saved.length);
        await rename(to, backup);
        saved.push([backup, to]);
      }
      await rename(src, to);
      installed.push(to);
    }
  } catch (error) {
    for (const path of installed.reverse())
      await rm(path, { recursive: true, force: true });
    for (const [backup, to] of saved.reverse()) await rename(backup, to);
    throw error;
  }
}

export async function buildGames(ws, games, selected, requested) {
  const targetList = requested === "all" ? targets : [requested];
  if (targetList.some((t) => !targets.includes(t)))
    throw new Error("Choose portal, yandex, playgama, crazygames or all.");
  await mkdir(ws.out, { recursive: true });
  const staging = await mkdtemp(join(ws.out, ".build-"));
  try {
    const entries = [];
    for (const game of selected) {
      const dir = join(staging, game.slug),
        base = join(dir, "base"),
        native = join(dir, "native");
      await compile(game, base, native);
      for (const target of targetList) {
        try {
          const dest = join(dir, target);
          await pack(game, base, dest, target);
          entries.push([dest, join(ws.out, game.slug, target)]);
          if (target === "portal" && game.source.kind === "react")
            entries.push([native, join(ws.out, game.slug, "native")]);
          if (target !== "portal") {
            const name = game.slug + "-" + target + ".zip";
            const reportName = game.slug + "-" + target + ".size.json";
            const zip = await archives(dest);
            const report = sizeReport(zip, game.source);
            await writeFile(join(dir, name), zip);
            await writeFile(
              join(dir, reportName),
              JSON.stringify(report) + "\n",
            );
            entries.push([join(dir, name), join(ws.out, game.slug, name)]);
            entries.push([
              join(dir, reportName),
              join(ws.out, game.slug, reportName),
            ]);
            console.log(sizeLog(game.slug + "-" + target, report));
          }
        } catch (e) {
          throw new Error(game.slug + " / " + target + ": " + e.message, {
            cause: e,
          });
        }
      }
    }
    await writeFile(join(staging, "catalog.json"), json(catalog(games)));
    entries.push([join(staging, "catalog.json"), join(ws.out, "catalog.json")]);
    await writeFile(join(staging, "rules.json"), json(rules(games)));
    entries.push([join(staging, "rules.json"), join(ws.out, "rules.json")]);
    await swapAll(entries, staging);
    console.log(
      "Built " +
        selected.map((g) => g.slug).join(", ") +
        " → " +
        targetList.join(", "),
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function syncPortal(ws, games) {
  if (!ws.portal) throw new Error("Portal destination is not configured");
  await buildGames(ws, games, games, "portal");
  const tmp = await mkdtemp(join(ws.portal, ".dg-sync-"));
  try {
    const lib = join(tmp, "lib"),
      components = join(tmp, "components");
    await mkdir(lib);
    await mkdir(components);
    const entries = [],
      catalog = [],
      imports = [],
      registry = [];
    for (const game of games) {
      const folder = join(ws.out, game.slug);
      const { slug, title, genre, description, controls } = game;
      const item = {
        slug,
        title,
        status: game.status === "draft" ? "draft" : "published",
        genre,
        tag: game.tag ?? genre,
        type: game.type ?? genre,
        description,
        controls,
        sdk: runtimeConfig(game, "portal"),
      };
      const dest = join(tmp, "public", slug);
      if (game.source.kind === "react") {
        const native = join(components, slug);
        await cp(join(folder, "native"), native, { recursive: true });
        if (await exists(join(native, "assets"))) {
          await mkdir(dest, { recursive: true });
          await cp(join(native, "assets"), join(dest, "assets"), {
            recursive: true,
          });
        }
        await writeFile(
          join(native, "component.d.ts"),
          'import type {ComponentType} from "react";\ndeclare const Game:ComponentType<{sdk?:MauriGamesSDK}>;\nexport default Game;\n',
        );
        // Next compiles a literal import per component, including games created outside its project.
        const local = "game" + imports.length;
        imports.push(
          "import " + local + ' from "./' + slug + '/component.js";',
        );
        if (await exists(join(native, "component.css")))
          imports.push('import "./' + slug + '/component.css";');
        registry.push(JSON.stringify(slug) + ":" + local);
      } else {
        await cp(join(folder, "portal"), dest, { recursive: true });
        const query = new URLSearchParams(game.portalQuery);
        query.set("portal", "1");
        item.frameSrc = "/games/" + slug + "/index.html?" + query;
      }
      if (game.cover) {
        const ext = game.cover.split(".").at(-1);
        if (!["webp", "png", "jpg", "jpeg", "svg", "avif"].includes(ext))
          throw new Error(slug + ": invalid cover format");
        await mkdir(dest, { recursive: true });
        await cp(
          resolve(game.folder, game.cover),
          join(dest, "dg-cover." + ext),
        );
        item.cover = "/games/" + slug + "/dg-cover." + ext;
      }
      if (await exists(dest))
        entries.push([dest, join(ws.portal, "public/games", slug)]);
      catalog.push(item);
    }
    await writeFile(
      join(components, "games.tsx"),
      "'use client';\nimport type {ComponentType} from 'react';\n" +
        imports.join("\n") +
        "\nexport const nativeGames:Record<string,ComponentType<{sdk?:MauriGamesSDK}>>={" +
        registry.join(",") +
        "};\n",
    );
    await writeFile(join(lib, "catalog.json"), json(catalog));
    await writeFile(
      join(lib, "portal-sdk.js"),
      await sdkFile("portal", true, resolveSDKProfile(undefined, true)),
    );
    await writeFile(
      join(lib, "portal-sdk.d.ts"),
      "export function createSDK(config:DGConfig):MauriGamesSDK;\nexport function bindPortalFrame(frame:HTMLIFrameElement,config:DGConfig):()=>void;\n",
    );
    await cp(resolve(platform, "sdk/global.d.ts"), join(lib, "dg-sdk.d.ts"));
    entries.push(
      [lib, join(ws.portal, "lib/generated")],
      [components, join(ws.portal, "components/generated")],
    );
    await swapAll(entries, tmp);
    console.log("Synced " + catalog.length + " games to " + ws.portal);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
