import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  clearSDKCache,
  resolveSDKProfile,
  sdkFile,
} from "../cli/build.mjs";

const matchClient = /arena\.protobuf\.v1/;
const socialBridge = /dg:social/;
const lobbyProbe = /\/healthz/;

test("resolveSDKProfile picks match, social-only, or solo", () => {
  assert.equal(resolveSDKProfile({ multiplayer: { bots: true } }), "match");
  assert.equal(
    resolveSDKProfile({ multiplayer: {}, social: true }),
    "match",
  );
  assert.equal(resolveSDKProfile({ social: true }), "social");
  assert.equal(resolveSDKProfile({ social: false }), "solo");
  assert.equal(resolveSDKProfile({}), "solo");
  assert.equal(resolveSDKProfile(undefined, true), "match");
  assert.equal(resolveSDKProfile({ social: true }, true), "match");
});

for (const order of [
  ["solo", "match"],
  ["match", "solo"],
]) {
  test("portal IIFE cache keeps solo and match distinct (" + order.join("→") + ")", async () => {
    clearSDKCache();
    const texts = {};
    for (const profile of order) {
      texts[profile] = Buffer.from(
        await sdkFile("portal", false, profile),
      ).toString();
    }
    const soloAgain = Buffer.from(
      await sdkFile("portal", false, "solo"),
    ).toString();
    const matchAgain = Buffer.from(
      await sdkFile("portal", false, "match"),
    ).toString();
    assert.equal(soloAgain, texts.solo);
    assert.equal(matchAgain, texts.match);
    assert.notEqual(texts.solo, texts.match);
    assert.doesNotMatch(texts.solo, matchClient);
    assert.doesNotMatch(texts.solo, socialBridge);
    assert.doesNotMatch(texts.solo, lobbyProbe);
    assert.match(texts.match, matchClient);
    assert.match(texts.match, socialBridge);
  });
}

test("social-only keeps the bridge and drops the match client", async () => {
  clearSDKCache();
  const social = Buffer.from(
    await sdkFile("yandex", false, "social"),
  ).toString();
  const match = Buffer.from(
    await sdkFile("yandex", false, "match"),
  ).toString();
  assert.match(social, socialBridge);
  assert.doesNotMatch(social, matchClient);
  assert.doesNotMatch(social, lobbyProbe);
  assert.match(match, matchClient);
  assert.ok(social.length < match.length);
});

test("native portal SDK stays on the full match profile", async () => {
  clearSDKCache();
  const native = Buffer.from(
    await sdkFile("portal", true, "solo"),
  ).toString();
  assert.match(native, matchClient);
  assert.match(native, socialBridge);
  assert.match(native, /export\s*\{[^}]*createSDK/);
});

test("createSDK with match defines exposes social and multiplayer; solo omits them", async () => {
  async function bundle(profile) {
    const includeSocial = profile !== "solo";
    const includeMatch = profile === "match";
    const { outputFiles } = await build({
      entryPoints: [new URL("../sdk/create.ts", import.meta.url).pathname],
      bundle: true,
      platform: "browser",
      minify: true,
      format: "esm",
      write: false,
      define: {
        __DG_FEATURE_SOCIAL__: includeSocial ? "true" : "false",
        __DG_FEATURE_MATCH__: includeMatch ? "true" : "false",
      },
      plugins: [
        {
          name: "test-adapter",
          setup(builder) {
            builder.onResolve({ filter: /^@dg\/adapter$/ }, () => ({
              path: "adapter",
              namespace: "fixture",
            }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              contents:
                "export const makeAdapter=()=>globalThis.fixtureAdapter;",
            }));
          },
        },
      ],
    });
    const source = Buffer.from(outputFiles[0].contents).toString();
    const mod = await import(
      "data:text/javascript;base64," +
        Buffer.from(outputFiles[0].contents).toString("base64")
    );
    return { source, mod };
  }

  globalThis.window = new EventTarget();
  globalThis.parent = window;
  globalThis.document = new EventTarget();
  globalThis.location = new URL("https://example.test");
  globalThis.localStorage = globalThis.sessionStorage = {
    getItem() {
      return null;
    },
    setItem() {},
  };
  globalThis.fixtureAdapter = {
    async init() {},
    event() {},
    active() {},
    load: async () => null,
    save: async () => {},
  };
  const config = {
    target: "portal",
    slug: "plane",
    build: "1",
    rulesVersion: "1",
    score: [{ field: "points", order: "desc" }],
  };

  const solo = await bundle("solo");
  assert.doesNotMatch(solo.source, matchClient);
  assert.doesNotMatch(solo.source, socialBridge);
  assert.doesNotMatch(solo.source, lobbyProbe);
  const soloSdk = solo.mod.createSDK(config);
  assert.equal(soloSdk.social, undefined);
  assert.equal(soloSdk.multiplayer, undefined);
  assert.equal(typeof soloSdk.pause, "function");
  assert.equal(typeof soloSdk.graphics.tier, "number");
  await soloSdk.initialized;
  soloSdk.dispose();

  const social = await bundle("social");
  assert.match(social.source, socialBridge);
  assert.doesNotMatch(social.source, matchClient);
  assert.doesNotMatch(social.source, lobbyProbe);
  const socialSdk = social.mod.createSDK(config);
  assert.equal(typeof socialSdk.social.capabilities, "function");
  assert.equal(socialSdk.multiplayer, undefined);
  socialSdk.dispose();

  const match = await bundle("match");
  assert.match(match.source, matchClient);
  assert.match(match.source, socialBridge);
  const matchSdk = match.mod.createSDK(config);
  assert.equal(typeof matchSdk.social.capabilities, "function");
  assert.equal(typeof matchSdk.multiplayer.openLobby, "function");
  matchSdk.dispose();
});
