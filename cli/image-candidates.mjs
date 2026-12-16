import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export function isImage(bytes, format) {
  const tag = (offset, length) => bytes.toString("latin1", offset, offset + length);
  if (format === "avif") return tag(4, 8) === "ftypavif";
  if (format === "jxl")
    return (bytes[0] === 0xff && bytes[1] === 0x0a) ||
      bytes.subarray(0, 12).equals(Buffer.from("0000000c4a584c200d0a870a", "hex"));
  return format === "webp" && tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP";
}

// Comparison only. Never replace a game's chosen format or package extra files.
export async function candidates(input, dir, prefix) {
  const rows = [];
  for (const [format, label, tool, args] of [
    ["avif", "avif crf32", "ffmpeg", ["-nostdin", "-loglevel", "error", "-i", input,
      "-frames:v", "1", "-c:v", "libsvtav1", "-preset", "4", "-crf", "32",
      "-pix_fmt", "yuv420p", "-f", "avif"]],
    ["jxl", "jxl q80", "magick", [input, "-quality", "80", "-define", "jxl:effort=9"]],
  ]) {
    const file = join(dir, prefix + "sample." + format);
    try {
      await run(tool, [...args, file], { timeout: 120000 });
      const bytes = await readFile(file);
      if (!isImage(bytes, format)) throw Error("unexpected file signature");
      rows.push({ label, size: bytes.length });
    } catch (error) {
      console.warn(label, "skipped:", error.code || error.message.split("\n")[0]);
    }
  }
  return rows;
}
