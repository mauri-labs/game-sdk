import { candidates, isImage } from "./image-candidates.mjs";
import { createHash, randomUUID } from "node:crypto";
import { execFile as execFileCb } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);
const COMPARE_QUALITIES = [55, 68, 78];

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertPortableRelative(path, label) {
  if (typeof path !== "string" || !path) {
    throw new Error(label + " must be a non-empty portable relative path");
  }
  if (
    isAbsolute(path) ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path)
  ) {
    throw new Error(label + " must be a portable relative path: " + path);
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(label + " must be a portable relative path: " + path);
  }
}

async function lstatOrNull(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function assertNotSymlink(path, label) {
  const st = await lstatOrNull(path);
  if (st?.isSymbolicLink()) {
    throw new Error(label + " must not be a symlink: " + path);
  }
  return st;
}

async function resolveGamePath(folder, rel, label, { mustExist = false } = {}) {
  assertPortableRelative(rel, label);
  const abs = resolve(folder, rel.split("/").join(sep));
  const back = relative(folder, abs);
  if (!back || back.startsWith("..") || isAbsolute(back)) {
    throw new Error(label + " escapes game folder: " + rel);
  }

  let cur = folder;
  for (const part of back.split(sep)) {
    cur = join(cur, part);
    const st = await assertNotSymlink(cur, label);
    if (!st) {
      if (mustExist) throw new Error(label + " not found: " + rel);
      break;
    }
  }

  if (mustExist) {
    const st = await assertNotSymlink(abs, label);
    if (!st?.isFile()) {
      throw new Error(label + " must be a regular file: " + rel);
    }
    const realFolder = await realpath(folder);
    const realFile = await realpath(abs);
    const realBack = relative(realFolder, realFile);
    if (!realBack || realBack.startsWith("..") || isAbsolute(realBack)) {
      throw new Error(label + " escapes game folder: " + rel);
    }
  }

  return abs;
}

function claim(paths, abs, rel) {
  abs = abs.normalize("NFC").toLowerCase();
  if (paths.has(abs)) throw new Error("path collision: " + rel);
  paths.set(abs, rel);
}

function printHashes(recipe, hashes) {
  console.log(recipe.input);
  console.log("  inputHash: " + hashes.inputHash);
  console.log("  outputHash: " + hashes.outputHash);
  if (hashes.thumbnailHash) {
    console.log("  thumbnailHash: " + hashes.thumbnailHash);
  }
}

async function writeAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function encodeWebp(inputPath, quality, outputPath) {
  await execFile("cwebp", [
    "-quiet",
    "-m",
    "6",
    "-pass",
    "10",
    "-af",
    "-mt",
    "-q",
    String(quality),
    inputPath,
    "-o",
    outputPath,
  ]);
}

async function encodeThumbnail(inputPath, outputPath) {
  await execFile("magick", [
    inputPath,
    "-resize",
    "184x104^",
    "-gravity",
    "SouthWest",
    "-extent",
    "184x104",
    "-quality",
    "74",
    "-define",
    "webp:method=6",
    outputPath,
  ]);
}

async function webp(path) {
  const bytes = await readFile(path);
  if (!isImage(bytes, "webp")) throw Error("Unexpected WebP signature: " + path);
  return bytes;
}

function validateRecipe(recipe, index) {
  if (!recipe || typeof recipe !== "object") {
    throw new Error("images[" + index + "] must be an object");
  }
  if (typeof recipe.input !== "string") {
    throw new Error("images[" + index + "].input must be a string");
  }
  if (typeof recipe.output !== "string") {
    throw new Error("images[" + index + "].output must be a string");
  }
  if (
    typeof recipe.quality !== "number" ||
    !Number.isFinite(recipe.quality) ||
    recipe.quality < 0 ||
    recipe.quality > 100
  ) {
    throw new Error("images[" + index + "].quality must be 0–100");
  }
  if (recipe.thumbnail !== undefined && typeof recipe.thumbnail !== "string") {
    throw new Error("images[" + index + "].thumbnail must be a string");
  }
}

async function bindRecipe(folder, recipe, index, claimed) {
  validateRecipe(recipe, index);
  const inputPath = await resolveGamePath(folder, recipe.input, "input", {
    mustExist: true,
  });
  claim(claimed, inputPath, recipe.input);

  const outputPath = await resolveGamePath(folder, recipe.output, "output");
  claim(claimed, outputPath, recipe.output);

  let thumbnailPath;
  if (recipe.thumbnail) {
    thumbnailPath = await resolveGamePath(
      folder,
      recipe.thumbnail,
      "thumbnail",
    );
    claim(claimed, thumbnailPath, recipe.thumbnail);
  }

  for (const dest of [outputPath, thumbnailPath].filter(Boolean))
    if (!dest.endsWith(".webp")) throw Error("Expected .webp output");
  return { recipe, inputPath, outputPath, thumbnailPath };
}

async function requireFile(abs, label, rel) {
  const st = await assertNotSymlink(abs, label);
  if (!st?.isFile()) throw new Error(label + " not found: " + rel);
}

async function runCheck(bound) {
  const { recipe, inputPath, outputPath, thumbnailPath } = bound;
  await requireFile(outputPath, "output", recipe.output);

  const hashes = {
    inputHash: digest(await readFile(inputPath)),
    outputHash: digest(await webp(outputPath)),
  };

  if (recipe.thumbnail) {
    await requireFile(thumbnailPath, "thumbnail", recipe.thumbnail);
    hashes.thumbnailHash = digest(await webp(thumbnailPath));
  }

  printHashes(recipe, hashes);

  if (
    recipe.inputHash !== hashes.inputHash ||
    recipe.outputHash !== hashes.outputHash ||
    (recipe.thumbnail && recipe.thumbnailHash !== hashes.thumbnailHash)
  ) {
    throw new Error("stale assets: " + recipe.input);
  }
}

async function runCompare(bound, tempDir, index) {
  const { recipe, inputPath } = bound;
  const inputBytes = await readFile(inputPath);
  const rows = [];
  const prefix = index + "-";

  for (const quality of COMPARE_QUALITIES) {
    const out = join(tempDir, prefix + "q" + quality + ".webp");
    await encodeWebp(inputPath, quality, out);
    rows.push({
      label: "webp q" + quality,
      size: (await webp(out)).byteLength,
    });
  }

  rows.push(...await candidates(inputPath, tempDir, prefix));

  console.log("compare " + recipe.input + " input=" + inputBytes.byteLength);
  const width = Math.max(...rows.map((row) => row.label.length));
  for (const row of rows) {
    console.log("  " + row.label.padEnd(width) + "  " + row.size);
  }
}

async function runEncode(bound, tempDir, index) {
  const { recipe, inputPath, outputPath, thumbnailPath } = bound;
  const inputBytes = await readFile(inputPath);
  const prefix = index + "-";
  const webpPath = join(tempDir, prefix + "out.webp");
  await encodeWebp(inputPath, recipe.quality, webpPath);
  const webpBytes = await webp(webpPath);
  if (webpBytes.byteLength >= inputBytes.byteLength) {
    throw new Error(
      "refusing larger lossy output for " +
        recipe.input +
        " (" +
        webpBytes.byteLength +
        " >= " +
        inputBytes.byteLength +
        ")",
    );
  }

  const hashes = {
    inputHash: digest(inputBytes),
    outputHash: digest(webpBytes),
  };

  let thumbBytes;
  if (thumbnailPath) {
    const thumbTemp = join(tempDir, prefix + "thumb.webp");
    await encodeThumbnail(inputPath, thumbTemp);
    thumbBytes = await webp(thumbTemp);
    hashes.thumbnailHash = digest(thumbBytes);
  }

  await writeAtomic(outputPath, webpBytes);
  if (thumbnailPath) await writeAtomic(thumbnailPath, thumbBytes);

  printHashes(recipe, hashes);
}

/**
 * Prepare image recipes from game.source.images.
 * @param {{ folder: string, source?: { images?: object[] } }} game
 * @param {{ compare?: boolean, check?: boolean }} [options]
 */
export async function prepareImages(
  game,
  { compare = false, check = false } = {},
) {
  if (compare && check) {
    throw new Error("compare and check are mutually exclusive");
  }
  if (typeof game?.folder !== "string" || !game.folder || !isAbsolute(game.folder)) {
    throw new Error("game.folder must be an absolute path");
  }

  const images = game.source?.images;
  if (images == null) return;
  if (!Array.isArray(images)) {
    throw new Error("game.source.images must be an array");
  }

  const folder = game.folder;
  const claimed = new Map();
  const bound = [];
  for (let i = 0; i < images.length; i++) {
    bound.push(await bindRecipe(folder, images[i], i, claimed));
  }

  if (check) {
    for (const item of bound) await runCheck(item);
    return;
  }

  const tempDir = await mkdtemp(join(tmpdir(), "dg-images-"));
  try {
    for (let i = 0; i < bound.length; i++) {
      if (compare) await runCompare(bound[i], tempDir, i);
      else await runEncode(bound[i], tempDir, i);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
