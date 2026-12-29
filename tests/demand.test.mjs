import { test } from "bun:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { openDemand } from "../sdk/demand.mjs";

const BASE = "https://cdn.example/games/demo/";
const ID = "game-id";
const encoder = new TextEncoder();

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return hex(new Uint8Array(digest));
}

function gzip(bytes) {
  return gzipSync(Buffer.from(bytes));
}

function streamBody(bytes, chunkSize = 7) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= data.byteLength) {
        controller.close();
        return;
      }
      const next = data.subarray(offset, offset + chunkSize);
      offset += next.byteLength;
      controller.enqueue(next);
    },
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function makeKeys() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]);
  const key = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, key };
}

async function signCatalog(catalog, pair) {
  const bytes = encoder.encode(catalog);
  return new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, bytes),
  );
}

function pack(over = {}) {
  return {
    id: "core",
    kind: "data",
    quality: "default",
    access: "public",
    depends: [],
    files: [],
    ...over,
  };
}

function catalogObject(over = {}) {
  return {
    format: 1,
    id: ID,
    version: 1,
    requires: [],
    packages: [pack()],
    ...over,
  };
}

async function fileRecord(path, payload, chunks) {
  const data = payload instanceof Uint8Array ? payload : encoder.encode(payload);
  const record = {
    path,
    bytes: data.byteLength,
    sha256: await sha256Hex(data),
    data,
  };
  if (chunks) {
    record.chunks = [];
    for (const part of chunks) {
      const slice = part instanceof Uint8Array ? part : encoder.encode(part);
      record.chunks.push({
        bytes: slice.byteLength,
        sha256: await sha256Hex(slice),
        data: slice,
      });
    }
  }
  return record;
}

function catalogFile(record) {
  const file = {
    path: record.path,
    bytes: record.bytes,
    sha256: record.sha256,
  };
  if (record.chunks) {
    file.chunks = record.chunks.map(({ bytes, sha256 }) => ({ bytes, sha256 }));
  }
  return file;
}

function blocksFrom(records) {
  const blocks = new Map();
  for (const record of records) {
    if (record.chunks) {
      for (const chunk of record.chunks) blocks.set(chunk.sha256, chunk.data);
    } else {
      blocks.set(record.sha256, record.data);
    }
  }
  return blocks;
}

function hashFromUrl(url) {
  const match = String(url).match(/\/blocks\/([0-9a-f]{64})\.gz(?:$|\?)/);
  return match ? match[1] : null;
}

function createFakeFetch(blocks, options = {}) {
  const calls = [];
  const gates = options.gates ?? new Map();
  const overrides = options.overrides ?? new Map();
  async function fakeFetch(input, init = {}) {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    const headers = init.headers;
    const headerBag =
      headers && typeof headers.get === "function"
        ? {
            authorization: headers.get("authorization"),
            cookie: headers.get("cookie"),
          }
        : {
            authorization: headers?.Authorization ?? headers?.authorization ?? null,
            cookie: headers?.Cookie ?? headers?.cookie ?? null,
          };
    calls.push({
      url,
      method: init.method ?? "GET",
      credentials: init.credentials,
      redirect: init.redirect,
      authorization: headerBag.authorization,
      cookie: headerBag.cookie,
      signal: init.signal,
    });
    if (options.offline) throw new Error("offline");
    if (init.signal?.aborted) {
      const error = new Error("Aborted");
      error.name = "AbortError";
      throw error;
    }
    const hash = hashFromUrl(url);
    if (options.onRequest) await options.onRequest({ url, hash, init, calls });
    const gate = hash && gates.get(hash);
    if (gate) await gate;
    if (init.signal?.aborted) {
      const error = new Error("Aborted");
      error.name = "AbortError";
      throw error;
    }
    if (overrides.has(hash)) return overrides.get(hash)(url, init, hash);
    const raw = hash ? blocks.get(hash) : undefined;
    if (!raw) return new Response("missing", { status: 404 });
    const body = options.body ? options.body(raw, hash) : gzip(raw);
    return new Response(streamBody(body), {
      status: 200,
      headers: { "content-type": "application/gzip" },
    });
  }
  fakeFetch.calls = calls;
  fakeFetch.urls = () => calls.map((call) => call.url);
  fakeFetch.hashes = () =>
    calls.map((call) => hashFromUrl(call.url)).filter(Boolean);
  return fakeFetch;
}

function memoryCache(options = {}) {
  const store = new Map();
  const puts = [];
  const gets = [];
  function keyOf(request) {
    if (typeof request === "string") return request;
    if (request instanceof URL) return request.href;
    if (request && typeof request.url === "string") return request.url;
    return String(request);
  }
  function hashOf(key) {
    const match = String(key).match(/[0-9a-f]{64}/);
    return match ? match[0] : String(key);
  }
  async function read(request) {
    const key = keyOf(request);
    gets.push(key);
    const hit = store.get(key) ?? store.get(hashOf(key));
    if (!hit) return undefined;
    return new Response(hit.slice(), {
      headers: { "content-type": "application/octet-stream" },
    });
  }
  const cache = {
    store,
    puts,
    gets,
    keyOf,
    hashOf,
    async match(request) {
      return read(request);
    },
    async put(request, response) {
      const key = keyOf(request);
      const bytes = new Uint8Array(await response.arrayBuffer());
      store.set(key, bytes);
      store.set(hashOf(key), bytes);
      puts.push({ key, hash: hashOf(key), bytes: bytes.slice() });
    },
    storedRaw() {
      return [...store.values()];
    },
    poison(hash, bytes) {
      const corrupt = bytes instanceof Uint8Array ? bytes : encoder.encode(bytes);
      for (const [key, value] of store) {
        if (key === hash || key.includes(hash) || hashOf(key) === hash) {
          store.set(key, corrupt.slice());
        } else if (value.byteLength && hashOf(key) === hash) {
          store.set(key, corrupt.slice());
        }
      }
      store.set(hash, corrupt.slice());
    },
  };
  if (!options.cacheStorage) {
    cache.get = read;
  }
  return cache;
}

async function signedFixture(over = {}) {
  const keys = over.keys ?? (await makeKeys());
  const files = over.files ?? [await fileRecord("data/map.bin", "map-bytes")];
  const packages =
    over.packages ??
    [pack({ files: files.map(catalogFile), ...(over.pack ?? {}) })];
  const body = catalogObject({
    requires: over.requires ?? [],
    packages,
    ...(over.catalog ?? {}),
  });
  const catalog = over.catalogText ?? JSON.stringify(body);
  const signature = over.signature ?? (await signCatalog(catalog, keys.pair));
  return {
    keys,
    files,
    body,
    catalog,
    signature,
    blocks: over.blocks ?? blocksFrom(files),
    packages: over.packageIds ?? packages.map((item) => item.id),
    features: over.features ?? [],
  };
}

function openOptions(fixture, extras = {}) {
  return {
    base: extras.base ?? BASE,
    id: extras.id ?? ID,
    key: extras.key ?? fixture.keys.key,
    catalog: extras.catalog ?? fixture.catalog,
    signature: extras.signature ?? fixture.signature,
    packages: extras.packages ?? fixture.packages,
    features: extras.features ?? fixture.features,
    cache: extras.cache,
    fetch: extras.fetch,
  };
}

async function openSigned(fixture, extras = {}) {
  return openDemand(openOptions(fixture, extras));
}

async function readBytes(response) {
  return new Uint8Array(await response.arrayBuffer());
}

async function expectFailure(promise) {
  try {
    const value = await promise;
    if (value instanceof Response) {
      assert.equal(value.ok, false);
      return value;
    }
    assert.fail("expected rejection or failed Response");
  } catch (error) {
    if (error && error.code === "ERR_ASSERTION") throw error;
    return error;
  }
}

function assertNoNetwork(fetch) {
  assert.equal(fetch.calls.length, 0);
}

function assertBlockPolicy(fetch, hashes) {
  const expected = hashes.map((hash) => BASE + "blocks/" + hash + ".gz");
  assert.deepEqual(fetch.urls().slice().sort(), expected.slice().sort());
  for (const call of fetch.calls) {
    assert.equal(call.method, "GET");
    assert.equal(call.credentials, "omit");
    assert.equal(call.redirect, "error");
    assert.equal(call.authorization, null);
    assert.equal(call.cookie, null);
    assert.match(call.url, /^https:\/\/cdn\.example\/games\/demo\/blocks\/[0-9a-f]{64}\.gz$/);
  }
}

test("openDemand verifies the signed catalog and downloads nothing", async () => {
  const fixture = await signedFixture({
    requires: ["webgl"],
    features: ["webgl"],
  });
  const fetch = createFakeFetch(fixture.blocks);
  const cache = memoryCache();
  const demand = await openSigned(fixture, { fetch, cache, features: ["webgl"] });
  assert.equal(typeof demand.resource, "function");
  assertNoNetwork(fetch);
  assert.equal(cache.puts.length, 0);
});

test("signature or catalog tamper rejects before any fetch", async () => {
  const fixture = await signedFixture();
  const fetch = createFakeFetch(fixture.blocks);
  const badSig = fixture.signature.slice();
  badSig[0] ^= 0xff;
  await expectFailure(openSigned(fixture, { fetch, signature: badSig }));
  assertNoNetwork(fetch);

  const tampered = fixture.catalog.replace("map.bin", "map.bin ");
  await expectFailure(openSigned(fixture, { fetch, catalog: tampered }));
  assertNoNetwork(fetch);

  const spaced = fixture.catalog + "\n";
  await expectFailure(openSigned(fixture, { fetch, catalog: spaced }));
  assertNoNetwork(fetch);

  const other = await makeKeys();
  await expectFailure(openSigned(fixture, { fetch, key: other.key }));
  assertNoNetwork(fetch);
});

test("rejects private access, missing deps or features, and malformed catalogs with zero fetches", async () => {
  const keys = await makeKeys();
  const file = await fileRecord("data/map.bin", "ok");
  const fetch = createFakeFetch(blocksFrom([file]));

  const cases = [
    signedFixture({
      keys,
      files: [file],
      pack: { access: "private" },
    }),
    signedFixture({
      keys,
      files: [file],
      packages: [
        pack({
          files: [catalogFile(file)],
          depends: ["missing-pack"],
        }),
      ],
    }),
    signedFixture({
      keys,
      files: [file],
      requires: ["webgl"],
      features: [],
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: { packages: [pack({ files: [{ ...catalogFile(file), bytes: -1 }] })] },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: { packages: [pack({ files: [{ ...catalogFile(file), bytes: 1.5 }] })] },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), sha256: "zz" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [
          pack({ files: [{ ...catalogFile(file), sha256: "A".repeat(64) }] }),
        ],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      packages: [
        pack({ id: "core", files: [catalogFile(file)] }),
        pack({ id: "core", files: [catalogFile(await fileRecord("data/b.bin", "b"))] }),
      ],
    }),
    signedFixture({
      keys,
      files: [file],
      packages: [
        pack({
          files: [catalogFile(file), catalogFile(file)],
        }),
      ],
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [
          pack({
            files: [
              {
                ...catalogFile(file),
                bytes: 3,
                chunks: [
                  { bytes: 2, sha256: file.sha256 },
                  { bytes: 1, sha256: file.sha256 },
                ],
              },
            ],
          }),
        ],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      packageIds: ["missing-pack"],
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), path: "code.js" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), path: "mod.wasm" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), path: "../map.bin" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), path: "/data/map.bin" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), path: "data/./map.bin" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [pack({ files: [{ ...catalogFile(file), path: "data\\map.bin" }] })],
      },
    }),
    signedFixture({
      keys,
      files: [file],
      catalog: {
        packages: [
          pack({ files: [{ ...catalogFile(file), path: "data/%2e%2e/map.bin" }] }),
        ],
      },
    }),
  ];

  for (const fixture of await Promise.all(cases)) {
    await expectFailure(
      openSigned(fixture, {
        fetch,
        features: fixture.features,
        packages: fixture.packages,
      }),
    );
    assertNoNetwork(fetch);
  }
});

test("selected packages resolve dependencies and requires can name a selected package", async () => {
  const keys = await makeKeys();
  const tex = await fileRecord("tex/a.png", "tex-bytes");
  const scene = await fileRecord("scenes/main.json", '{"ok":true}');
  const fixture = await signedFixture({
    keys,
    files: [tex, scene],
    requires: ["scene-base"],
    features: [],
    packages: [
      pack({
        id: "tex-base",
        files: [catalogFile(tex)],
      }),
      pack({
        id: "scene-base",
        depends: ["tex-base"],
        files: [catalogFile(scene)],
      }),
    ],
    packageIds: ["scene-base"],
  });
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch });
  assertNoNetwork(fetch);
  const response = await demand.resource("tex/a.png");
  assert.equal(response.status, 200);
  assert.deepEqual(await readBytes(response), tex.data);
  assertBlockPolicy(fetch, [tex.sha256]);
});

test("full GET returns 200 verified bytes and fetches gzip blocks with the documented policy", async () => {
  const fixture = await signedFixture();
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch });
  assertNoNetwork(fetch);
  const response = await demand.resource("data/map.bin");
  assert.equal(response.status, 200);
  assert.deepEqual(await readBytes(response), fixture.files[0].data);
  assertBlockPolicy(fetch, [fixture.files[0].sha256]);
});

test("inclusive Range returns 206 and Content-Range, including ranges that cross chunks", async () => {
  const left = encoder.encode("0123456789");
  const right = encoder.encode("abcdefghij");
  const payload = new Uint8Array(left.byteLength + right.byteLength);
  payload.set(left, 0);
  payload.set(right, left.byteLength);
  const file = await fileRecord("data/chunked.bin", payload, [left, right]);
  const fixture = await signedFixture({ files: [file] });
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch });

  const head = await demand.resource("data/chunked.bin", {
    headers: { Range: "bytes=0-3" },
  });
  assert.equal(head.status, 206);
  assert.equal(head.headers.get("Content-Range"), "bytes 0-3/" + payload.byteLength);
  assert.deepEqual(await readBytes(head), payload.subarray(0, 4));

  const crossed = await demand.resource("data/chunked.bin", {
    headers: { Range: "bytes=8-12" },
  });
  assert.equal(crossed.status, 206);
  assert.equal(
    crossed.headers.get("Content-Range"),
    "bytes 8-12/" + payload.byteLength,
  );
  assert.deepEqual(await readBytes(crossed), payload.subarray(8, 13));

  await expectFailure(
    demand.resource("data/chunked.bin", { headers: { Range: "bytes=0-" } }),
  );
  await expectFailure(
    demand.resource("data/chunked.bin", { headers: { Range: "bytes=8-99" } }),
  );
});

test("resource demands only the chunks needed for the path or range", async () => {
  const left = encoder.encode("AAAAAAAAAA");
  const right = encoder.encode("BBBBBBBBBB");
  const payload = new Uint8Array(20);
  payload.set(left, 0);
  payload.set(right, 10);
  const chunked = await fileRecord("data/chunked.bin", payload, [left, right]);
  const other = await fileRecord("data/other.bin", "other-file");
  const fixture = await signedFixture({
    files: [chunked, other],
    packages: [
      pack({
        files: [catalogFile(chunked), catalogFile(other)],
      }),
    ],
  });
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch });

  const tail = await demand.resource("data/chunked.bin", {
    headers: { Range: "bytes=12-15" },
  });
  assert.equal(tail.status, 206);
  assert.deepEqual(await readBytes(tail), payload.subarray(12, 16));
  assert.deepEqual(fetch.hashes(), [chunked.chunks[1].sha256]);

  const first = await demand.resource("data/other.bin");
  assert.equal(first.status, 200);
  assert.deepEqual(await readBytes(first), other.data);
  assert.deepEqual(fetch.hashes(), [chunked.chunks[1].sha256, other.sha256]);
  assert.equal(fetch.hashes().includes(chunked.chunks[0].sha256), false);
});

test("gzip inflate enforces a hard uncompressed limit, exact lengths, and SHA-256", async () => {
  const payload = encoder.encode("exact-bytes");
  const file = await fileRecord("data/map.bin", payload);
  const fixture = await signedFixture({ files: [file] });

  const tooLong = createFakeFetch(fixture.blocks, {
    body: () => gzip(encoder.encode("exact-bytes-EXTRA")),
  });
  const demandLong = await openSigned(fixture, { fetch: tooLong });
  await expectFailure(demandLong.resource("data/map.bin"));

  const tooShort = createFakeFetch(fixture.blocks, {
    body: () => gzip(encoder.encode("short")),
  });
  const demandShort = await openSigned(fixture, { fetch: tooShort });
  await expectFailure(demandShort.resource("data/map.bin"));

  const wrongHash = createFakeFetch(fixture.blocks, {
    body: () => gzip(encoder.encode("exact-byteS")),
  });
  const demandHash = await openSigned(fixture, { fetch: wrongHash });
  await expectFailure(demandHash.resource("data/map.bin"));

  const notGzip = createFakeFetch(fixture.blocks, {
    body: (raw) => raw,
  });
  const demandRaw = await openSigned(fixture, { fetch: notGzip });
  await expectFailure(demandRaw.resource("data/map.bin"));
});

test("full-file read verifies whole-file SHA-256 after chunks assemble", async () => {
  const left = encoder.encode("chunk-left");
  const right = encoder.encode("chunk-right");
  const payload = new Uint8Array(left.byteLength + right.byteLength);
  payload.set(left, 0);
  payload.set(right, left.byteLength);
  const file = await fileRecord("data/chunked.bin", payload, [left, right]);
  file.sha256 = await sha256Hex(encoder.encode("not-the-file"));
  const fixture = await signedFixture({
    files: [file],
    blocks: blocksFrom([
      {
        ...file,
        chunks: file.chunks,
      },
    ]),
  });
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch });
  await expectFailure(demand.resource("data/chunked.bin"));

  const ranged = await demand.resource("data/chunked.bin", {
    headers: { Range: "bytes=0-3" },
  });
  assert.equal(ranged.status, 206);
  assert.deepEqual(await readBytes(ranged), payload.subarray(0, 4));
});

test("corrupt blocks fail and are not treated as verified content", async () => {
  const fixture = await signedFixture();
  const fetch = createFakeFetch(fixture.blocks, {
    overrides: new Map([
      [
        fixture.files[0].sha256,
        async () =>
          new Response(streamBody(gzip(encoder.encode("tampered!!"))), {
            status: 200,
          }),
      ],
    ]),
  });
  const cache = memoryCache();
  const demand = await openSigned(fixture, { fetch, cache });
  await expectFailure(demand.resource("data/map.bin"));
  for (const bytes of cache.storedRaw()) {
    assert.notDeepEqual(bytes, encoder.encode("tampered!!"));
  }
});

test("concurrent readers coalesce one in-flight fetch per hash", async () => {
  const fixture = await signedFixture();
  const gate = deferred();
  const started = deferred();
  const fetch = createFakeFetch(fixture.blocks, {
    gates: new Map([[fixture.files[0].sha256, gate.promise]]),
    async onRequest() {
      started.resolve();
    },
  });
  const demand = await openSigned(fixture, { fetch });
  assertNoNetwork(fetch);
  const first = demand.resource("data/map.bin");
  const second = demand.resource("data/map.bin");
  await started.promise;
  assert.equal(fetch.calls.length, 1);
  gate.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(await readBytes(a), fixture.files[0].data);
  assert.deepEqual(await readBytes(b), fixture.files[0].data);
  assert.equal(fetch.calls.length, 1);
});

test("aborting one waiter does not poison the shared fetch", async () => {
  const fixture = await signedFixture();
  const gate = deferred();
  const started = deferred();
  const fetch = createFakeFetch(fixture.blocks, {
    gates: new Map([[fixture.files[0].sha256, gate.promise]]),
    async onRequest() {
      started.resolve();
    },
  });
  const demand = await openSigned(fixture, { fetch });
  assertNoNetwork(fetch);
  const abort = new AbortController();
  const cancelled = demand.resource("data/map.bin", { signal: abort.signal });
  const survivor = demand.resource("data/map.bin");
  await started.promise;
  abort.abort();
  await expectFailure(cancelled);
  gate.resolve();
  const response = await survivor;
  assert.equal(response.status, 200);
  assert.deepEqual(await readBytes(response), fixture.files[0].data);
  assert.equal(fetch.calls.length, 1);
});

test("cache stores verified raw chunks, revalidates on read, and supports offline replay", async () => {
  const fixture = await signedFixture();
  const cache = memoryCache();
  const online = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch: online, cache });
  const first = await demand.resource("data/map.bin");
  assert.deepEqual(await readBytes(first), fixture.files[0].data);
  assert.ok(cache.puts.length >= 1);
  const stored = cache.puts[0].bytes;
  assert.deepEqual(stored, fixture.files[0].data);
  assert.equal(await sha256Hex(stored), fixture.files[0].sha256);
  assert.notEqual(stored[0], 0x1f);

  const warmFetch = createFakeFetch(fixture.blocks);
  const warm = await openSigned(fixture, { fetch: warmFetch, cache });
  const replay = await warm.resource("data/map.bin");
  assert.equal(replay.status, 200);
  assert.deepEqual(await readBytes(replay), fixture.files[0].data);
  assertNoNetwork(warmFetch);

  cache.poison(fixture.files[0].sha256, encoder.encode("corrupt-cache"));
  const repairFetch = createFakeFetch(fixture.blocks);
  const repaired = await openSigned(fixture, { fetch: repairFetch, cache });
  const fixed = await repaired.resource("data/map.bin");
  assert.deepEqual(await readBytes(fixed), fixture.files[0].data);
  assert.equal(repairFetch.calls.length, 1);

  cache.poison(fixture.files[0].sha256, encoder.encode("corrupt-cache"));
  const offlineRepair = createFakeFetch(fixture.blocks, { offline: true });
  const broken = await openSigned(fixture, { fetch: offlineRepair, cache });
  await expectFailure(broken.resource("data/map.bin"));

  const cold = memoryCache();
  const offline = createFakeFetch(fixture.blocks, { offline: true });
  const coldDemand = await openSigned(fixture, { fetch: offline, cache: cold });
  await expectFailure(coldDemand.resource("data/map.bin"));
});

test("CacheStorage-style match and put cache verified raw chunks", async () => {
  const fixture = await signedFixture();
  const cache = memoryCache({ cacheStorage: true });
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch, cache });
  const first = await demand.resource("data/map.bin");
  assert.deepEqual(await readBytes(first), fixture.files[0].data);
  assert.ok(cache.puts.length >= 1);
  assert.deepEqual(cache.puts[0].bytes, fixture.files[0].data);

  const offline = createFakeFetch(fixture.blocks, { offline: true });
  const replay = await openSigned(fixture, { fetch: offline, cache });
  const response = await replay.resource("data/map.bin");
  assert.equal(response.status, 200);
  assert.deepEqual(await readBytes(response), fixture.files[0].data);
});

test("warm offline open replays verified cache without network", async () => {
  const fixture = await signedFixture();
  const cache = memoryCache();
  const online = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch: online, cache });
  await demand.resource("data/map.bin");

  const offline = createFakeFetch(fixture.blocks, { offline: true });
  const replay = await openSigned(fixture, { fetch: offline, cache });
  const response = await replay.resource("data/map.bin");
  assert.equal(response.status, 200);
  assert.deepEqual(await readBytes(response), fixture.files[0].data);
});

test("loader waits on the current fetch and does not poll", async () => {
  const fixture = await signedFixture();
  const fetch = createFakeFetch(fixture.blocks);
  const demand = await openSigned(fixture, { fetch });
  assertNoNetwork(fetch);
  await demand.resource("data/map.bin");
  const after = fetch.calls.length;
  assert.equal(after, 1);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fetch.calls.length, after);
});
