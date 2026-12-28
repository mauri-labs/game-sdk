import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";

const MAX_FILE_BYTES = 300 * 1024 * 1024;
const HASH_VERSION = "dg-publish-inventory-v1";
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;
const REQUIRED = ["index.html", "dg-sdk/config.js"];

const CONTENT_TYPES = new Map([
  [".html", "text/html"],
  [".htm", "text/html"],
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".json", "application/json"],
  [".txt", "text/plain"],
  [".md", "text/markdown"],
  [".xml", "application/xml"],
  [".webmanifest", "application/manifest+json"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".eot", "application/vnd.ms-fontobject"],
  [".wasm", "application/wasm"],
  [".bin", "application/octet-stream"],
  [".pkr", "application/octet-stream"],
  [".glb", "model/gltf-binary"],
  [".gltf", "model/gltf+json"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".m4a", "audio/mp4"],
  [".aac", "audio/aac"],
  [".flac", "audio/flac"],
  [".opus", "audio/ogg"],
  [".webm", "video/webm"],
  [".mp4", "video/mp4"],
]);

const SECRET_NAME =
  /(?:^|[._-])(?:secret|secrets|credential|credentials|password|passwd|private[-_]?key)(?:[._-]|$)/i;
const SECRET_BASENAME =
  /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|\.npmrc|\.netrc|\.?htpasswd)(?:\.|$)/i;
const SECRET_EXT = /\.(?:pem|key|p12|pfx|crt|cer)$/i;

function fail(message) {
  throw new Error(message);
}

function posixRelative(root, absolute) {
  return relative(root, absolute).split(sep).join("/");
}

function isSecretPath(rel) {
  const base = rel.split("/").at(-1);
  if (
    SECRET_BASENAME.test(base) ||
    SECRET_EXT.test(base) ||
    SECRET_NAME.test(base)
  )
    return true;
  return rel.split("/").some((part) => SECRET_NAME.test(part));
}

function assertSafeRelative(rel) {
  if (!rel || rel.startsWith("/") || rel.includes("\\") || rel.includes("\0"))
    fail("Unsafe inventory path: " + rel);
  if (/[:?#%&"'<>\s]|:\/\//.test(rel))
    fail("Unsafe inventory path or URL characters: " + rel);
  const parts = rel.split("/");
  if (parts.some((part) => !part || part === "." || part === ".."))
    fail("Unsafe inventory path: " + rel);
  if (parts.some((part) => part.startsWith(".")))
    fail("Hidden inventory path: " + rel);
  if (parts.some((part) => !SAFE_SEGMENT.test(part)))
    fail("Unsafe inventory path or URL characters: " + rel);
  if (isSecretPath(rel)) fail("Secret inventory path: " + rel);
}

function contentTypeFor(rel) {
  const ext = extname(rel).toLowerCase();
  const type = CONTENT_TYPES.get(ext);
  if (!type) fail("Unsupported inventory extension: " + rel);
  return type;
}

async function streamHashes(absolute) {
  const md5 = createHash("md5");
  const sha256 = createHash("sha256");
  let size = 0;
  const stream = createReadStream(absolute);
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > MAX_FILE_BYTES)
      fail("Inventory file exceeds 300MB: " + absolute);
    md5.update(chunk);
    sha256.update(chunk);
  }
  return {
    size,
    md5: md5.digest("hex"),
    sha256: sha256.digest("hex"),
  };
}

function inventoryHash(files) {
  const digest = createHash("sha256");
  digest.update(HASH_VERSION + "\n");
  for (const file of files)
    digest.update(file.path + "\0" + file.sha256 + "\n");
  return digest.digest("hex");
}

async function walk(root, dir, files) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    const st = await lstat(absolute);
    const rel = posixRelative(root, absolute);
    if (st.isSymbolicLink()) fail("Symlink rejected: " + rel);
    assertSafeRelative(rel);
    if (st.isDirectory()) {
      await walk(root, absolute, files);
      continue;
    }
    if (!st.isFile()) fail("Unsupported inventory entry: " + rel);
    if (st.size > MAX_FILE_BYTES) fail("Inventory file exceeds 300MB: " + rel);
    const contentType = contentTypeFor(rel);
    const hashed = await streamHashes(absolute);
    const after = await lstat(absolute);
    if (after.isSymbolicLink() || !after.isFile() || after.size !== hashed.size)
      fail("Inventory file changed while hashing: " + rel);
    files.push({
      path: rel,
      absolute,
      size: hashed.size,
      md5: hashed.md5,
      sha256: hashed.sha256,
      contentType,
    });
  }
}

/**
 * Inventory a deployable portal build directory for CDN publication.
 * @param {string} root
 * @returns {Promise<{ files: Array<{ path: string, absolute: string, size: number, md5: string, sha256: string, contentType: string }>, hash: string }>}
 */
export async function inventory(root) {
  if (typeof root !== "string" || !root)
    fail("inventory root must be a directory path");
  const absoluteRoot = resolve(root);
  let st;
  try {
    st = await lstat(absoluteRoot);
  } catch {
    fail("inventory root not found: " + absoluteRoot);
  }
  if (st.isSymbolicLink()) fail("Symlink rejected: " + absoluteRoot);
  if (!st.isDirectory()) fail("inventory root must be a directory");

  const files = [];
  await walk(absoluteRoot, absoluteRoot, files);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const paths = new Set(files.map((file) => file.path));
  for (const required of REQUIRED) {
    if (!paths.has(required))
      fail("Portal build is missing required file: " + required);
  }

  return { files, hash: inventoryHash(files) };
}
