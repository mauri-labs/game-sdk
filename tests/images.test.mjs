import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareImages } from "../cli/images.mjs";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), "dg-images-test-"));
  await mkdir(join(folder, "masters"), { recursive: true });
  await mkdir(join(folder, "public/art"), { recursive: true });
  const input = Buffer.from("master-city-bytes-v1");
  const output = Buffer.from("RIFF0000WEBP-city-v1");
  const thumb = Buffer.from("RIFF0000WEBP-thumb-v1");
  await writeFile(join(folder, "masters/city.webp"), input);
  await writeFile(join(folder, "public/art/city.webp"), output);
  await writeFile(join(folder, "public/art/city-thumb.webp"), thumb);
  const recipe = {
    input: "masters/city.webp",
    output: "public/art/city.webp",
    quality: 78,
    thumbnail: "public/art/city-thumb.webp",
    inputHash: sha256(input),
    outputHash: sha256(output),
    thumbnailHash: sha256(thumb),
  };
  return {
    folder,
    recipe,
    async cleanup() {
      await rm(folder, { recursive: true, force: true });
    },
  };
}

test("check mode verifies committed hashes and prints updates", async (t) => {
  const fx = await fixture();
  t.after(fx.cleanup);
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await prepareImages(
      { folder: fx.folder, source: { images: [fx.recipe] } },
      { check: true },
    );
  } finally {
    console.log = log;
  }
  assert.match(lines.join("\n"), /inputHash: /);
  assert.match(lines.join("\n"), /outputHash: /);
  assert.match(lines.join("\n"), /thumbnailHash: /);
  assert.equal(
    await readFile(join(fx.folder, "public/art/city.webp"), "utf8"),
    "RIFF0000WEBP-city-v1",
  );
});

test("check mode throws on stale assets", async (t) => {
  const fx = await fixture();
  t.after(fx.cleanup);
  const stale = { ...fx.recipe, outputHash: "0".repeat(64) };
  await assert.rejects(
    prepareImages(
      { folder: fx.folder, source: { images: [stale] } },
      { check: true },
    ),
    /stale assets/,
  );
});

test("rejects unsafe relative paths", async (t) => {
  const fx = await fixture();
  t.after(fx.cleanup);
  const cases = [
    { ...fx.recipe, input: "../city.webp" },
    { ...fx.recipe, output: "public\\art\\city.webp" },
    { ...fx.recipe, output: "/tmp/city.webp" },
    { ...fx.recipe, thumbnail: "public/art/./city-thumb.webp" },
    { ...fx.recipe, input: "masters//city.webp" },
  ];
  for (const recipe of cases) {
    await assert.rejects(
      prepareImages(
        { folder: fx.folder, source: { images: [recipe] } },
        { check: true },
      ),
      /portable relative path|escapes game folder|not found/,
    );
  }
});

test("rejects path collisions and input overwrite", async (t) => {
  const fx = await fixture();
  t.after(fx.cleanup);
  await assert.rejects(
    prepareImages(
      {
        folder: fx.folder,
        source: {
          images: [
            fx.recipe,
            {
              input: "masters/city.webp",
              output: "public/art/other.webp",
              quality: 68,
            },
          ],
        },
      },
      { check: true },
    ),
    /path collision/,
  );
  await assert.rejects(
    prepareImages(
      {
        folder: fx.folder,
        source: {
          images: [
            {
              input: "masters/city.webp",
              output: "masters/city.webp",
              quality: 78,
            },
          ],
        },
      },
      { check: true },
    ),
    /path collision/,
  );
});

test("rejects symlinked inputs", async (t) => {
  const fx = await fixture();
  t.after(fx.cleanup);
  const linked = join(fx.folder, "masters/linked.webp");
  await symlink(join(fx.folder, "masters/city.webp"), linked);
  await assert.rejects(
    prepareImages(
      {
        folder: fx.folder,
        source: {
          images: [
            {
              ...fx.recipe,
              input: "masters/linked.webp",
              inputHash: fx.recipe.inputHash,
            },
          ],
        },
      },
      { check: true },
    ),
    /symlink/,
  );
});

test("no-op without images; compare and check are exclusive", async () => {
  await prepareImages({ folder: "/tmp/unused-game", source: {} });
  await prepareImages({
    folder: "/tmp/unused-game",
    source: { images: [] },
  });
  await assert.rejects(
    prepareImages(
      { folder: "/tmp/unused-game", source: { images: [{}] } },
      { compare: true, check: true },
    ),
    /mutually exclusive/,
  );
  await assert.rejects(
    prepareImages({ folder: "relative", source: { images: [{}] } }),
    /absolute path/,
  );
});

test("extensions alone cannot identify AVIF and JPEG XL", async () => {
  const { isImage } = await import("../cli/image-candidates.mjs");
  const bytes = Buffer.from("RIFF0000WEBP");
  assert.equal(isImage(bytes, "avif"), false);
  assert.equal(isImage(bytes, "jxl"), false);
  assert.equal(isImage(Buffer.from("0000ftypavif"), "avif"), true);
  assert.equal(isImage(Buffer.from([0xff, 10]), "jxl"), true);
});
