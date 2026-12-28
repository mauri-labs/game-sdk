import { test } from "node:test";
import assert from "node:assert/strict";
import * as publish from "../cli/publish-r2.mjs";
import { uploadR2 } from "../cli/publish-r2.mjs";

const BUCKET = "mauri-games";
const PREFIX = "breakwater/1.0.0/";

function digest(seed, size) {
  return seed.repeat(size).slice(0, size);
}

function file(path, extras = {}) {
  return {
    path,
    absolute: extras.absolute ?? "/tmp/breakwater/" + path,
    size: extras.size ?? 12,
    md5: extras.md5 ?? digest("a", 32),
    sha256: extras.sha256 ?? digest("b", 64),
    contentType: extras.contentType ?? "application/octet-stream",
  };
}

function objectFor(entry, extras = {}) {
  return {
    key: extras.key ?? PREFIX + entry.path,
    etag: extras.etag ?? entry.md5,
    size: extras.size ?? entry.size,
  };
}

function fakeCloud(initial = []) {
  const objects = new Map(initial.map((item) => [item.key, { ...item }]));
  const calls = [];
  const files = new Map();

  async function run(argv) {
    calls.push(argv.slice());
    if (argv[0] !== "r2" || argv[1] !== "objects")
      throw new Error("unexpected cf invocation");

    if (argv[2] === "list") {
      const prefix = argv[argv.indexOf("--prefix") + 1];
      return [...objects.values()].filter((item) =>
        item.key.startsWith(prefix),
      );
    }

    if (argv[2] === "put") {
      const key = argv[3];
      const absolute = argv[argv.indexOf("--file") + 1];
      const entry = files.get(absolute);
      if (!entry) throw new Error("missing local file " + absolute);
      const stored = { key, etag: entry.md5, size: entry.size };
      objects.set(key, stored);
      return { key, etag: entry.md5 };
    }

    throw new Error("unexpected cf command " + argv[2]);
  }

  return {
    objects,
    calls,
    files,
    run,
    remember(entries) {
      for (const entry of entries) files.set(entry.absolute, entry);
    },
  };
}

test("exports only the named uploadR2 function", () => {
  assert.deepEqual(Object.keys(publish), ["uploadR2"]);
  assert.equal(typeof uploadR2, "function");
});

test("uploads missing objects and returns uploaded and skipped counts", async () => {
  const index = file("index.html", {
    size: 20,
    md5: digest("1", 32),
    contentType: "text/html",
  });
  const script = file("game.js", {
    size: 40,
    md5: digest("2", 32),
    contentType: "text/javascript",
  });
  const cloud = fakeCloud([objectFor(index)]);
  cloud.remember([index, script]);

  const result = await uploadR2({
    bucket: BUCKET,
    prefix: PREFIX,
    files: [index, script],
    run: cloud.run,
  });

  assert.deepEqual(result, { uploaded: 1, skipped: 1 });
  assert.deepEqual(cloud.calls[0], [
    "r2",
    "objects",
    "list",
    "--bucket-name",
    BUCKET,
    "--prefix",
    PREFIX,
    "--per-page",
    "1000",
  ]);
  assert.deepEqual(
    cloud.calls.find((argv) => argv[2] === "put"),
    [
      "r2",
      "objects",
      "put",
      PREFIX + "game.js",
      "--bucket-name",
      BUCKET,
      "--file",
      script.absolute,
      "--content-type",
      "text/javascript",
    ],
  );
  assert.equal(cloud.calls.at(-1)[2], "list");
  assert.equal(cloud.calls.filter((argv) => argv[2] === "list").length, 2);
  assert.equal(cloud.objects.get(PREFIX + "game.js").etag, script.md5);
});

test("skips a complete matching release without putting objects", async () => {
  const index = file("index.html", { contentType: "text/html" });
  const cloud = fakeCloud([objectFor(index, { etag: '"' + index.md5 + '"' })]);
  cloud.remember([index]);

  const result = await uploadR2({
    bucket: BUCKET,
    prefix: PREFIX,
    files: [index],
    run: cloud.run,
  });

  assert.deepEqual(result, { uploaded: 0, skipped: 1 });
  assert.equal(
    cloud.calls.some((argv) => argv[2] === "put"),
    false,
  );
});

test("fails on unknown or mismatched objects before uploading", async () => {
  const index = file("index.html");
  const unknown = fakeCloud([
    { key: PREFIX + "secret.bin", etag: digest("c", 32), size: 4 },
  ]);
  unknown.remember([index]);
  await assert.rejects(
    uploadR2({
      bucket: BUCKET,
      prefix: PREFIX,
      files: [index],
      run: unknown.run,
    }),
    /unknown object/,
  );
  assert.equal(
    unknown.calls.some((argv) => argv[2] === "put"),
    false,
  );

  const mismatched = fakeCloud([objectFor(index, { size: 99 })]);
  mismatched.remember([index]);
  await assert.rejects(
    uploadR2({
      bucket: BUCKET,
      prefix: PREFIX,
      files: [index],
      run: mismatched.run,
    }),
    /mismatched object/,
  );
  assert.equal(
    mismatched.calls.some((argv) => argv[2] === "put"),
    false,
  );

  const etagMismatch = fakeCloud([objectFor(index, { etag: digest("d", 32) })]);
  etagMismatch.remember([index]);
  await assert.rejects(
    uploadR2({
      bucket: BUCKET,
      prefix: PREFIX,
      files: [index],
      run: etagMismatch.run,
    }),
    /mismatched object/,
  );
});

test("fails on unsafe paths, prefixes, buckets and incomplete file metadata", async () => {
  const cloud = fakeCloud();
  const good = file("index.html");
  cloud.remember([good]);
  const base = {
    bucket: BUCKET,
    prefix: PREFIX,
    files: [good],
    run: cloud.run,
  };

  const unsafe = [
    { ...base, prefix: "breakwater/1.0.0" },
    { ...base, prefix: "../breakwater/1.0.0/" },
    { ...base, prefix: "breakwater/../1.0.0/" },
    { ...base, bucket: "Bad_Bucket" },
    { ...base, files: [file("../index.html")] },
    { ...base, files: [file("/tmp/index.html")] },
    { ...base, files: [file("assets\\game.js")] },
    { ...base, files: [file("assets/./game.js")] },
    { ...base, files: [{ ...good, absolute: "relative/index.html" }] },
    { ...base, files: [{ ...good, md5: "nope" }] },
    { ...base, files: [{ ...good, sha256: "nope" }] },
    { ...base, files: [{ ...good, contentType: "text/html\nX-Injected: 1" }] },
  ];

  for (const options of unsafe) {
    await assert.rejects(
      uploadR2(options),
      /unsafe|immutable|bucket|digest|MIME|portable/,
    );
  }
  assert.equal(cloud.calls.length, 0);
});

test("fails when a listing returns 1000 or more objects", async () => {
  const files = [file("index.html")];
  const listing = Array.from({ length: 1000 }, (_, index) => ({
    key: PREFIX + "extra-" + index,
    etag: digest("e", 32),
    size: 1,
  }));
  let lists = 0;
  await assert.rejects(
    uploadR2({
      bucket: BUCKET,
      prefix: PREFIX,
      files,
      run: async (argv) => {
        if (argv[2] === "list") {
          lists += 1;
          return listing;
        }
        throw new Error("put should not run");
      },
    }),
    /1000 or more/,
  );
  assert.equal(lists, 1);
});

test("uploads with bounded concurrency 4", async () => {
  const files = Array.from({ length: 8 }, (_, index) =>
    file("asset-" + index + ".bin", { md5: digest(String(index), 32) }),
  );
  const cloud = fakeCloud();
  cloud.remember(files);

  let inFlight = 0;
  let maxInFlight = 0;
  const started = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const run = async (argv) => {
    if (argv[2] !== "put") return cloud.run(argv);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    started.push(argv[3]);
    if (started.length === 4) release();
    await gate;
    try {
      return await cloud.run(argv);
    } finally {
      inFlight -= 1;
    }
  };

  const pending = uploadR2({
    bucket: BUCKET,
    prefix: PREFIX,
    files,
    run,
  });
  await gate;
  assert.equal(maxInFlight, 4);
  assert.equal(started.length, 4);
  const result = await pending;
  assert.deepEqual(result, { uploaded: 8, skipped: 0 });
  assert.equal(maxInFlight, 4);
});

test("drains in-flight uploads after a failure and starts no further puts", async () => {
  const files = Array.from({ length: 6 }, (_, index) =>
    file("asset-" + index + ".bin", { md5: digest(String(index + 1), 32) }),
  );
  const cloud = fakeCloud();
  cloud.remember(files);

  const started = [];
  const finished = [];
  let releaseSlow;
  const slow = new Promise((resolve) => {
    releaseSlow = resolve;
  });
  let rejectFirst;
  const first = new Promise((_, reject) => {
    rejectFirst = reject;
  });

  const run = async (argv) => {
    if (argv[2] !== "put") return cloud.run(argv);
    started.push(argv[3]);
    if (started.length === 4) {
      queueMicrotask(() => rejectFirst(new Error("put failed")));
    }
    if (argv[3] === PREFIX + "asset-0.bin") {
      await first;
    } else {
      await slow;
      finished.push(argv[3]);
      return cloud.run(argv);
    }
  };

  const pending = uploadR2({
    bucket: BUCKET,
    prefix: PREFIX,
    files,
    run,
  });

  while (started.length < 4) await Promise.resolve();
  await Promise.resolve();
  assert.equal(started.length, 4);
  assert.equal(started.includes(PREFIX + "asset-4.bin"), false);
  assert.equal(started.includes(PREFIX + "asset-5.bin"), false);

  let settled = false;
  pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await Promise.resolve();
  assert.equal(settled, false);

  releaseSlow();
  await assert.rejects(pending, /put failed/);
  assert.equal(finished.length, 3);
  assert.equal(started.length, 4);
});

test("verifies the final listing once and fails if it is incomplete", async () => {
  const index = file("index.html");
  const cloud = fakeCloud();
  cloud.remember([index]);
  let lists = 0;

  await assert.rejects(
    uploadR2({
      bucket: BUCKET,
      prefix: PREFIX,
      files: [index],
      run: async (argv) => {
        if (argv[2] === "list") {
          lists += 1;
          if (lists === 1) return [];
          return [];
        }
        return cloud.run(argv);
      },
    }),
    /final listing does not match|unknown object|mismatched object/,
  );
  assert.equal(lists, 2);
});
