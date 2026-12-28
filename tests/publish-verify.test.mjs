import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as publishVerify from "../cli/publish-verify.mjs";
import { verifyCDN } from "../cli/publish-verify.mjs";

const BASE = "https://cdn.example/games/breakwater/1.0.0/";
const ORIGIN = "https://portal.example";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function file(path, body, contentType) {
  const bytes = Buffer.from(body);
  return {
    path,
    size: bytes.length,
    sha256: sha256(bytes),
    contentType,
    body: bytes,
  };
}

function headers(map) {
  return {
    get(name) {
      const key = String(name).toLowerCase();
      for (const [header, value] of Object.entries(map)) {
        if (header.toLowerCase() === key) return value;
      }
      return null;
    },
  };
}

function response({
  status = 200,
  body = Buffer.alloc(0),
  contentType = "application/octet-stream",
  cors = ORIGIN,
  redirected = false,
} = {}) {
  const bytes = Buffer.from(body);
  return {
    status,
    redirected,
    headers: headers({
      "content-type": contentType,
      ...(cors == null ? {} : { "access-control-allow-origin": cors }),
    }),
    body: [bytes.subarray(0, 2), bytes.subarray(2)],
  };
}

function catalog() {
  return [
    file("game.js", "console.log(1)", "text/javascript"),
    file("style.css", "body{}", "text/css"),
    file("mod.wasm", Buffer.from([0, 97, 115, 109]), "application/wasm"),
    file("icon.png", Buffer.from([1, 2, 3, 4]), "image/png"),
  ];
}

function fakeCDN(entries, overrides = {}) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const calls = [];
  async function fetcher(url, init) {
    calls.push({ url: String(url), init });
    const path = String(url).slice(BASE.length);
    if (overrides.respond)
      return overrides.respond(path, init, byPath.get(path));
    const entry = byPath.get(path);
    if (!entry) return response({ status: 404, cors: ORIGIN });
    return response({
      body: entry.body,
      contentType: entry.contentType,
      cors: overrides.cors ?? ORIGIN,
    });
  }
  fetcher.calls = calls;
  return fetcher;
}

test("exports only the named verifyCDN function", () => {
  assert.deepEqual(Object.keys(publishVerify), ["verifyCDN"]);
  assert.equal(typeof verifyCDN, "function");
});

test("verifies decoded hashes, lengths, MIME, status and CORS", async () => {
  const files = catalog();
  const fetcher = fakeCDN(files);
  const result = await verifyCDN({
    base: BASE,
    origin: ORIGIN + "/",
    files: files.map(({ body, ...entry }) => entry),
    fetcher,
  });

  assert.deepEqual(result, {
    count: 4,
    bytes: files.reduce((sum, entry) => sum + entry.size, 0),
  });
  assert.equal(fetcher.calls.length, 4);
  for (const call of fetcher.calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.redirect, "error");
    assert.equal(call.init.headers.Origin, ORIGIN);
    assert.ok(call.init.signal instanceof AbortSignal);
    assert.ok(String(call.url).startsWith(BASE));
  }
});

test("accepts wildcard CORS and JavaScript MIME aliases", async () => {
  const files = [file("runtime.mjs", "export {}", "application/javascript")];
  const fetcher = fakeCDN(files, { cors: "*" });
  const result = await verifyCDN({
    base: BASE,
    origin: ORIGIN,
    files: files.map(({ body, ...entry }) => entry),
    fetcher,
  });
  assert.deepEqual(result, { count: 1, bytes: files[0].size });
});

test("bounds concurrent GETs at 5 without polling", async () => {
  const files = Array.from({ length: 8 }, (_, index) =>
    file("part-" + index + ".bin", "x" + index, "application/octet-stream"),
  );
  let inFlight = 0;
  let maxInFlight = 0;
  let started = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let resolveFive;
  const fiveStarted = new Promise((resolve) => {
    resolveFive = resolve;
  });

  const fetcher = async (url) => {
    started += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (started === 5) resolveFive();
    await gate;
    inFlight -= 1;
    const path = String(url).slice(BASE.length);
    const entry = files.find((item) => item.path === path);
    return response({
      body: entry.body,
      contentType: entry.contentType,
    });
  };

  const pending = verifyCDN({
    base: BASE,
    origin: ORIGIN,
    files: files.map(({ body, ...entry }) => entry),
    fetcher,
  });
  await fiveStarted;
  assert.equal(started, 5);
  assert.equal(inFlight, 5);
  assert.equal(maxInFlight, 5);
  release();
  const result = await pending;
  assert.equal(started, 8);
  assert.equal(maxInFlight, 5);
  assert.deepEqual(result, {
    count: 8,
    bytes: files.reduce((sum, entry) => sum + entry.size, 0),
  });
});

test("rejects unsafe base, origin and file paths before fetching", async () => {
  const files = catalog().map(({ body, ...entry }) => entry);
  let fetches = 0;
  const fetcher = async () => {
    fetches += 1;
    return response();
  };

  await assert.rejects(
    () =>
      verifyCDN({
        base: "http://cdn.example/v1/",
        origin: ORIGIN,
        files,
        fetcher,
      }),
    /HTTPS/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: "https://cdn.example/v1",
        origin: ORIGIN,
        files,
        fetcher,
      }),
    /trailing slash/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: "http://portal.example",
        files,
        fetcher,
      }),
    /HTTPS/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files: [{ ...files[0], path: "../game.js" }],
        fetcher,
      }),
    /POSIX relative/,
  );
  assert.equal(fetches, 0);
});

test("fails redirects, non-200 status, CORS, MIME, length and hash errors", async () => {
  const files = catalog().map(({ body, ...entry }) => entry);
  const good = catalog();

  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files,
        fetcher: fakeCDN(good, {
          respond: () => response({ status: 302, redirected: true }),
        }),
      }),
    /redirected/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files,
        fetcher: fakeCDN(good, {
          respond: (_path, _init, entry) =>
            response({
              status: 404,
              body: entry.body,
              contentType: entry.contentType,
            }),
        }),
      }),
    /status 404/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files,
        fetcher: fakeCDN(good, { cors: "https://evil.example" }),
      }),
    /CORS/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files,
        fetcher: fakeCDN(good, {
          respond: (_path, _init, entry) =>
            response({
              body: entry.body,
              contentType: entry.path.endsWith(".js")
                ? "application/json"
                : entry.contentType,
            }),
        }),
      }),
    /Content-Type|MIME/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files,
        fetcher: fakeCDN(good, {
          respond: (_path, _init, entry) =>
            response({
              body: Buffer.concat([entry.body, Buffer.from("x")]),
              contentType: entry.contentType,
            }),
        }),
      }),
    /length mismatch/,
  );
  await assert.rejects(
    () =>
      verifyCDN({
        base: BASE,
        origin: ORIGIN,
        files,
        fetcher: fakeCDN(good, {
          respond: (_path, _init, entry) =>
            response({
              body: Buffer.alloc(entry.size, 7),
              contentType: entry.contentType,
            }),
        }),
      }),
    /SHA-256 mismatch/,
  );
});

test("hashes decoded bytes rather than a compressed transfer body", async () => {
  const decoded = Buffer.from("console.log('decoded')");
  const files = [
    {
      path: "game.js",
      size: decoded.length,
      sha256: sha256(decoded),
      contentType: "text/javascript",
    },
  ];
  const fetcher = async () =>
    response({
      body: decoded,
      contentType: "text/javascript; charset=utf-8",
    });
  const result = await verifyCDN({
    base: BASE,
    origin: ORIGIN,
    files,
    fetcher,
  });
  assert.deepEqual(result, { count: 1, bytes: decoded.length });
});
