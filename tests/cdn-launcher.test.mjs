import { test } from "node:test";
import assert from "node:assert/strict";
import * as launcher from "../cli/cdn-launcher.mjs";
import { cdnLauncher } from "../cli/cdn-launcher.mjs";

const BASE = "https://cdn.example/games/breakwater/1.0.0/";

const packed =
  "<!doctype html><html><head>" +
  '<script src="./dg-sdk/runtime.js"></script>' +
  "<title>Solo</title></head><body>" +
  '<a href="/credits.html">Credits</a>' +
  '<a href="/privacy.html">Privacy</a>' +
  '<script src="./game.js"></script>' +
  "</body></html>";

test("exports only the named cdnLauncher function", () => {
  assert.deepEqual(Object.keys(launcher), ["cdnLauncher"]);
  assert.equal(typeof cdnLauncher, "function");
});

test("injects HTTPS directory base at the start of head before scripts", () => {
  const html = cdnLauncher(packed, BASE);
  assert.match(
    html,
    /<head><base href="https:\/\/cdn\.example\/games\/breakwater\/1\.0\.0\/"><script src="\.\/dg-sdk\/runtime\.js"><\/script>/,
  );
  assert.ok(
    html.indexOf("<base href=") < html.indexOf("<script"),
    "base tag must precede scripts",
  );
});

test("rewrites root credits link to relative credits.html for the versioned CDN", () => {
  const html = cdnLauncher(packed, BASE);
  assert.match(html, /href="credits\.html"/);
  assert.doesNotMatch(html, /href="\/credits\.html"/);
  assert.match(html, /href="\/privacy\.html"/);
});

test("preserves page origin markup and unrelated HTML", () => {
  const html = cdnLauncher(packed, BASE);
  const expected =
    "<!doctype html><html><head>" +
    '<base href="' +
    BASE +
    '">' +
    '<script src="./dg-sdk/runtime.js"></script>' +
    "<title>Solo</title></head><body>" +
    '<a href="credits.html">Credits</a>' +
    '<a href="/privacy.html">Privacy</a>' +
    '<script src="./game.js"></script>' +
    "</body></html>";
  assert.equal(html, expected);
  assert.doesNotMatch(html, /https:\/\/cdn\.example\/games\/breakwater\/1\.0\.0\/credits/);
});

test("accepts a case-insensitive head tag with attributes", () => {
  const html = cdnLauncher(
    '<HTML><HEAD lang="en"><script src="a.js"></script></HEAD></HTML>',
    BASE,
  );
  assert.equal(
    html,
    '<HTML><HEAD lang="en"><base href="' +
      BASE +
      '"><script src="a.js"></script></HEAD></HTML>',
  );
});

test("rejects unsafe or non-directory CDN bases", () => {
  const bad = [
    "http://cdn.example/games/v1/",
    "https://user:pass@cdn.example/games/v1/",
    "https://cdn.example/games/v1/?v=1",
    "https://cdn.example/games/v1/#top",
    "https://cdn.example/games/v1",
    "/games/v1/",
    "https://cdn.example/games/../v1/",
    "https://cdn.example/games/%2e%2e/v1/",
    "https://cdn.example/games/v1/?",
    "https://cdn.example/games/v1/#",
    'https://cdn.example/games/v1/"onclick="alert(1)',
    "",
  ];
  for (const base of bad) {
    assert.throws(() => cdnLauncher(packed, base), /HTTPS directory URL/);
  }
});

test("rejects duplicate base and missing head", () => {
  assert.throws(
    () =>
      cdnLauncher(
        '<html><head><base href="https://other.example/"><title>x</title></head></html>',
        BASE,
      ),
    /already contains a base/,
  );
  assert.throws(
    () => cdnLauncher("<html><body>no head</body></html>", BASE),
    /missing a head/,
  );
});
