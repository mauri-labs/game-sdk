import { createHash } from "node:crypto";

const CONCURRENCY = 5;
const TIMEOUT_MS = 120_000;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const JS_MIME = new Set([
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/ecmascript",
  "application/ecmascript",
]);
const CSS_MIME = new Set(["text/css"]);
const WASM_MIME = new Set(["application/wasm"]);

function fail(message) {
  throw new Error(message);
}

function httpsUrl(value, label) {
  if (typeof value !== "string" || !value.startsWith("https://"))
    fail(label + " must be a fully qualified HTTPS URL");
  if (/[\s"'<>\\]/.test(value))
    fail(label + " must be a fully qualified HTTPS URL");
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(label + " must be a fully qualified HTTPS URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !url.hostname
  ) {
    fail(label + " must be a fully qualified HTTPS URL");
  }
  return url;
}

function versionBase(base) {
  const url = httpsUrl(base, "base");
  if (url.search || url.hash || !url.pathname.endsWith("/"))
    fail(
      "base must be a fully qualified HTTPS version directory with a trailing slash",
    );
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    fail(
      "base must be a fully qualified HTTPS version directory with a trailing slash",
    );
  }
  if (decoded.split("/").some((part) => part === "." || part === ".."))
    fail(
      "base must be a fully qualified HTTPS version directory with a trailing slash",
    );
  return url.href.endsWith("/") ? url.href : url.href + "/";
}

function portalOrigin(origin) {
  const url = httpsUrl(origin, "origin");
  if (url.search || url.hash) fail("origin must be a portal HTTPS URL");
  return url.origin;
}

function posixRelative(path) {
  if (typeof path !== "string" || path.length === 0) return false;
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes(":") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("%")
  ) {
    return false;
  }
  return path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

function mediaType(value) {
  if (typeof value !== "string") return "";
  return value.split(";", 1)[0].trim().toLowerCase();
}

function expectedKind(path) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "js";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".wasm")) return "wasm";
  return null;
}

function allowedMime(kind) {
  if (kind === "js") return JS_MIME;
  if (kind === "css") return CSS_MIME;
  if (kind === "wasm") return WASM_MIME;
  return null;
}

function header(response, name) {
  const headers = response?.headers;
  if (!headers || typeof headers.get !== "function") return null;
  return headers.get(name);
}

function corsAllowed(response, origin) {
  const allow = header(response, "access-control-allow-origin");
  return allow === "*" || allow === origin;
}

function validateFiles(files) {
  if (!Array.isArray(files)) fail("files must be an array");
  const seen = new Set();
  return files.map((file, index) => {
    if (!file || typeof file !== "object")
      fail("files[" + index + "] must be an object");
    const { path, size, sha256, contentType } = file;
    if (!posixRelative(path))
      fail("files[" + index + "].path must be a POSIX relative name");
    if (seen.has(path)) fail("duplicate file path " + path);
    seen.add(path);
    if (!Number.isInteger(size) || size < 0)
      fail("files[" + index + "].size must be a non-negative integer");
    if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256))
      fail("files[" + index + "].sha256 must be a SHA-256 hex digest");
    if (typeof contentType !== "string" || mediaType(contentType) === "")
      fail("files[" + index + "].contentType must be a MIME type");
    const kind = expectedKind(path);
    const declared = mediaType(contentType);
    const allowed = allowedMime(kind);
    if (allowed && !allowed.has(declared))
      fail(
        "files[" +
          index +
          "].contentType is not a valid " +
          kind.toUpperCase() +
          " MIME type",
      );
    return {
      path,
      size,
      sha256: sha256.toLowerCase(),
      contentType: declared,
      kind,
    };
  });
}

function requestSignal(parent) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return AbortSignal.any([timeout, parent]);
}

async function verifyFile(file, { base, origin, fetcher, signal }) {
  const url = new URL(file.path, base).href;
  let response;
  try {
    response = await fetcher(url, {
      method: "GET",
      redirect: "error",
      signal: requestSignal(signal),
      headers: { Origin: origin },
    });
  } catch (error) {
    fail(
      "CDN GET failed for " +
        file.path +
        (error && error.message ? ": " + error.message : ""),
    );
  }

  if (!response || typeof response !== "object")
    fail("CDN GET failed for " + file.path);
  if (response.redirected || (response.status >= 300 && response.status < 400))
    fail("CDN GET redirected for " + file.path);
  if (response.status !== 200)
    fail("CDN GET status " + response.status + " for " + file.path);
  if (!corsAllowed(response, origin))
    fail("CDN CORS rejected for " + file.path);

  const actualType = mediaType(header(response, "content-type"));
  if (actualType !== file.contentType)
    fail("CDN Content-Type mismatch for " + file.path);
  const allowed = allowedMime(file.kind);
  if (allowed && !allowed.has(actualType))
    fail("CDN MIME type rejected for " + file.path);

  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > file.size) fail("CDN length mismatch for " + file.path);
    hash.update(chunk);
  }
  if (size !== file.size) fail("CDN length mismatch for " + file.path);
  if (hash.digest("hex") !== file.sha256)
    fail("CDN SHA-256 mismatch for " + file.path);
}

async function mapPool(items, limit, worker) {
  if (items.length === 0) return;
  let next = 0;
  async function run() {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  }
  const n = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: n }, () => run()));
}

/**
 * Verify a published CDN version directory against a file manifest.
 *
 * @param {{
 *   base: string,
 *   origin: string,
 *   files: Array<{ path: string, size: number, sha256: string, contentType: string }>,
 *   fetcher?: typeof fetch,
 * }} options
 * @returns {Promise<{ count: number, bytes: number }>}
 */
export async function verifyCDN({ base, origin, files, fetcher = fetch } = {}) {
  const directory = versionBase(base);
  const corsOrigin = portalOrigin(origin);
  const manifest = validateFiles(files);
  if (typeof fetcher !== "function") fail("fetcher must be a function");

  const abort = new AbortController();
  let bytes = 0;
  try {
    await mapPool(manifest, CONCURRENCY, async (file) => {
      await verifyFile(file, {
        base: directory,
        origin: corsOrigin,
        fetcher,
        signal: abort.signal,
      });
      bytes += file.size;
    });
  } catch (error) {
    abort.abort();
    throw error;
  }

  return { count: manifest.length, bytes };
}
