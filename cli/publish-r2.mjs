import { isAbsolute } from "node:path";

const LIST_PAGE = 1000;
const CONCURRENCY = 4;
const SLUG = /^[a-z][a-z0-9-]{0,63}$/;
const RELEASE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,95}$/;
const PREFIX = /^([a-z][a-z0-9-]{0,63})\/([a-zA-Z0-9][a-zA-Z0-9._+-]{0,95})\/$/;
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const MD5 = /^[a-f0-9]{32}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const CONTENT_TYPE = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/;

function fail(message) {
  throw new Error(message);
}

function hex(value, pattern, label) {
  if (typeof value !== "string") fail(label + " must be a hex digest");
  const digest = value.toLowerCase();
  if (!pattern.test(digest)) fail(label + " must be a hex digest");
  return digest;
}

function normalizeEtag(etag) {
  if (typeof etag !== "string" || !etag) fail("object etag must be a string");
  let value = etag.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
    value = value.slice(1, -1);
  return value.toLowerCase();
}

function assertPortableRelative(path, label) {
  if (typeof path !== "string" || !path)
    fail(label + " must be a non-empty portable relative path");
  if (
    isAbsolute(path) ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path)
  ) {
    fail(label + " is unsafe: " + path);
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".."))
    fail(label + " is unsafe: " + path);
}

function assertAbsoluteFile(path) {
  if (
    typeof path !== "string" ||
    !path ||
    path.includes("\0") ||
    !isAbsolute(path)
  )
    fail("file absolute path is unsafe");
}

function assertBucket(bucket) {
  if (typeof bucket !== "string" || !BUCKET.test(bucket))
    fail("bucket must be a safe R2 bucket name");
}

function assertPrefix(prefix) {
  if (typeof prefix !== "string" || !PREFIX.test(prefix))
    fail('prefix must be an immutable "slug/release/" directory');
  const slug = prefix.slice(0, prefix.indexOf("/"));
  const release = prefix.slice(slug.length + 1, -1);
  if (!SLUG.test(slug) || !RELEASE.test(release))
    fail('prefix must be an immutable "slug/release/" directory');
}

function assertContentType(contentType) {
  if (typeof contentType !== "string" || !CONTENT_TYPE.test(contentType))
    fail("file contentType must be a MIME type");
}

function validateFiles(prefix, files) {
  if (!Array.isArray(files)) fail("files must be an array");
  if (files.length >= LIST_PAGE) fail("file list has 1000 or more entries");

  const expected = new Map();
  for (const file of files) {
    if (!file || typeof file !== "object") fail("file entry must be an object");
    assertPortableRelative(file.path, "file path");
    assertAbsoluteFile(file.absolute);
    if (!Number.isInteger(file.size) || file.size < 0)
      fail("file size must be a non-negative integer");
    const md5 = hex(file.md5, MD5, "file md5");
    hex(file.sha256, SHA256, "file sha256");
    assertContentType(file.contentType);

    const key = prefix + file.path;
    if (expected.has(key)) fail("duplicate file path: " + file.path);
    expected.set(key, {
      key,
      path: file.path,
      absolute: file.absolute,
      size: file.size,
      md5,
      contentType: file.contentType,
    });
  }
  return expected;
}

function parseListing(listing) {
  if (!Array.isArray(listing)) fail("object listing must be an array");
  if (listing.length >= LIST_PAGE)
    fail("listing returned 1000 or more objects");

  const objects = new Map();
  for (const item of listing) {
    if (!item || typeof item !== "object")
      fail("listed object must be an object");
    if (typeof item.key !== "string" || !item.key)
      fail("listed object key is invalid");
    if (!Number.isInteger(item.size) || item.size < 0)
      fail("listed object size is invalid");
    const etag = normalizeEtag(item.etag);
    if (objects.has(item.key))
      fail("listing contains duplicate key: " + item.key);
    objects.set(item.key, { key: item.key, etag, size: item.size });
  }
  return objects;
}

function reconcile(listed, expected, prefix) {
  const missing = [];
  let skipped = 0;

  for (const object of listed.values()) {
    if (!object.key.startsWith(prefix) || !expected.has(object.key))
      fail("unknown object in immutable prefix: " + object.key);
    const file = expected.get(object.key);
    if (object.size !== file.size || object.etag !== file.md5)
      fail("mismatched object in immutable prefix: " + object.key);
  }

  for (const file of expected.values()) {
    if (listed.has(file.key)) skipped += 1;
    else missing.push(file);
  }

  return { missing, skipped };
}

async function listObjects(run, bucket, prefix) {
  const listing = await run([
    "r2",
    "objects",
    "list",
    "--bucket-name",
    bucket,
    "--prefix",
    prefix,
    "--per-page",
    String(LIST_PAGE),
  ]);
  return parseListing(listing);
}

async function putObject(run, bucket, file) {
  const result = await run([
    "r2",
    "objects",
    "put",
    file.key,
    "--bucket-name",
    bucket,
    "--file",
    file.absolute,
    "--content-type",
    file.contentType,
  ]);
  if (!result || typeof result !== "object")
    fail("put response must be an object");
  if (result.key !== file.key)
    fail("put returned unexpected key for " + file.key);
  if (normalizeEtag(result.etag) !== file.md5)
    fail("put returned mismatched etag for " + file.key);
}

async function uploadMissing(run, bucket, missing) {
  if (!missing.length) return;

  let next = 0;
  let failure = null;
  const workers = Array.from(
    { length: Math.min(CONCURRENCY, missing.length) },
    async () => {
      while (!failure) {
        const index = next;
        if (index >= missing.length) return;
        next += 1;
        if (failure) return;
        try {
          await putObject(run, bucket, missing[index]);
        } catch (error) {
          if (!failure) failure = error;
          return;
        }
      }
    },
  );

  await Promise.all(workers);
  if (failure) throw failure;
}

/**
 * Upload a packed game release into an immutable R2 version directory.
 * Lists existing objects, fails closed on unknown or mismatched keys, uploads
 * only missing files with bounded concurrency, then verifies the prefix once.
 *
 * @param {{
 *   bucket: string,
 *   prefix: string,
 *   files: Array<{
 *     path: string,
 *     absolute: string,
 *     size: number,
 *     md5: string,
 *     sha256: string,
 *     contentType: string,
 *   }>,
 *   run: (argv: string[]) => Promise<unknown>,
 * }} options
 * @returns {Promise<{ uploaded: number, skipped: number }>}
 */
export async function uploadR2({ bucket, prefix, files, run } = {}) {
  assertBucket(bucket);
  assertPrefix(prefix);
  if (typeof run !== "function") fail("run must be an async function");
  const expected = validateFiles(prefix, files);

  const initial = await listObjects(run, bucket, prefix);
  const { missing, skipped } = reconcile(initial, expected, prefix);
  await uploadMissing(run, bucket, missing);

  const finalListing = await listObjects(run, bucket, prefix);
  reconcile(finalListing, expected, prefix);
  if (finalListing.size !== expected.size)
    fail("final listing does not match the release files");

  return { uploaded: missing.length, skipped };
}
