import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { merge, newer, publish } from "../cli/publish.mjs";
import { outputHashes, promote } from "../cli/publish-vercel.mjs";

const digest = (algo, s) => createHash(algo).update(s).digest("hex");

test("automatic release requires a higher numeric build", () => {
  assert.ok(newer("1.0.10-engine", "1.0.9-engine"));
  assert.ok(!newer("1.0.8", "1.0.8-engine"));
  assert.ok(!newer("1.0.9", "1.1.0"));
  assert.throws(() => newer("latest", "1.0.0"));
});

test("partial releases cannot drop entries or redirect an existing launcher", () => {
  const previous = {
    schema: 1,
    games: {
      other: {
        build: "1.0.0",
        release: "../bad",
        hash: "2".repeat(64),
        entry: "3".repeat(64),
      },
    },
  };
  assert.throws(
    () => merge({ slugs: ["other"] }, previous, new Map()),
    /invalid release/,
  );
  assert.throws(
    () => merge({ slugs: [] }, previous, new Map()),
    /remove existing/,
  );
});

test("mismatched stage and concurrent promotion both leave production alone", async () => {
  for (const mismatch of [true, false]) {
    const calls = [];
    const cloud = {
      vc: async (...args) => {
        calls.push(args[0]);
        return "https://stage.vercel.app";
      },
      hashes: async () => (mismatch ? {} : { file: "a" }),
      inspect: async (url) => (url ? "next" : "concurrent"),
    };
    await assert.rejects(
      promote(cloud, "original", { file: "a" }),
      mismatch ? /differ/ : /changed/,
    );
    assert.deepEqual(calls, ["deploy"]);
  }
});

test("one raised version builds, verifies R2, then promotes the complete catalogue", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dg-pub-test-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const workspace = { root, config: { publication: "site.mjs" } };
  await writeFile(
    join(root, "site.mjs"),
    `
    import {mkdir,writeFile} from 'node:fs/promises';
    export const origin='https://portal.example', cdn='https://cdn.example', bucket='my-bucket', slugs=['one','two'];
    export const versions=()=>({one:'1.1.0',two:'1.0.0'});
    export async function build({selected,out}){
      if(selected.join()!=='one') throw Error('Wrong build set');
      await mkdir(out+'/dg-sdk',{recursive:true});
      await writeFile(out+'/index.html','<head></head>one');
      await writeFile(out+'/dg-sdk/config.js','window.DG_CONFIG = {"slug":"one","build":"1.1.0","target":"portal"};');
      return {one:{dir:out,build:'1.1.0',card:{title:'One'}}};
    }
    export const render=async()=>{};
  `,
  );
  const original = {
    build: "1.0.0",
    release: "1.0.0",
    entry: digest("sha256", "<head></head>two"),
    hash: "0".repeat(64),
    card: { title: "Two" },
  };
  let manifest = JSON.stringify({
    schema: 1,
    games: { one: original, two: original },
  });
  let active = "old";
  const stored = new Map(),
    events = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "https://portal.example/releases.json")
      return new Response(manifest);
    if (url === "https://cdn.example/two/1.0.0/index.html")
      return new Response("<head></head>two");
    const file = stored.get(new URL(url).pathname.slice(1));
    events.push("verify");
    return new Response(file.data, {
      headers: {
        "Content-Type": file.mime,
        "Access-Control-Allow-Origin": "https://portal.example",
      },
    });
  });
  const open = async (_, cwd) => {
    const root = join(cwd, ".vercel/output");
    return {
      inspect: async (url) => (url ? "staged" : active),
      hashes: async (id) =>
        id === "old"
          ? { "static/releases.json": digest("sha1", manifest) }
          : outputHashes(root),
      cf: async (args) => {
        if (args[2] === "list") return [...stored.values()];
        const data = await readFile(args[args.indexOf("--file") + 1]);
        const obj = {
          key: args[3],
          data,
          size: data.length,
          etag: digest("md5", data),
          mime: args.at(-1),
        };
        events.push("put");
        stored.set(obj.key, obj);
        return obj;
      },
      vc: async (cmd, ...args) => {
        events.push(cmd);
        if (cmd === "deploy") {
          assert.ok(args.includes("--skip-domain"));
          assert.match(
            await readFile(join(root, "static/games/two/index.html"), "utf8"),
            /cdn\.example\/two\/1\.0\.0\//,
          );
          return "https://stage.vercel.app";
        }
        active = "staged";
        manifest = await readFile(join(root, "static/releases.json"), "utf8");
      },
    };
  };
  await publish(workspace, undefined, false, true, open);
  assert.deepEqual(events, [
    "put",
    "put",
    "verify",
    "verify",
    "deploy",
    "promote",
  ]);
  const games = JSON.parse(manifest).games;
  assert.deepEqual(games.two, original);
  assert.match(games.one.release, /^1\.1\.0-[a-f0-9]{16}$/);
  await publish(workspace, undefined, false, true, () =>
    assert.fail("same version reopened deployment"),
  );
});
