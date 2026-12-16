import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import {
  classifyPath,
  matchesRule,
  sizeLog,
  sizeReport,
} from "../cli/size-report.mjs";

test("classifies exact paths and directory prefixes", () => {
  const source = {
    deferred: ["assets/heavy/", "optional.wasm"],
    demand: ["assets/skins/", "bonus.json"],
  };
  assert.equal(classifyPath("assets/heavy/a.bin", source), "deferred");
  assert.equal(classifyPath("assets/heavy", source), "deferred");
  assert.equal(classifyPath("optional.wasm", source), "deferred");
  assert.equal(classifyPath("assets/skins/a.png", source), "demand");
  assert.equal(classifyPath("bonus.json", source), "demand");
  assert.equal(classifyPath("index.html", source), "critical");
  assert.equal(classifyPath("assets/other/x", source), "critical");
  assert.equal(matchesRule("assets/x", "assets/"), true);
  assert.equal(matchesRule("asset/x", "assets/"), false);
});

test("deferred wins over demand; missing lists are critical", () => {
  assert.equal(
    classifyPath("shared/x", {
      deferred: ["shared/"],
      demand: ["shared/"],
    }),
    "deferred",
  );
  assert.equal(classifyPath("index.html", {}), "critical");
  assert.equal(
    classifyPath("index.html", { deferred: null, demand: 1 }),
    "critical",
  );
});

test("size report totals archive and critical deflate bytes", () => {
  const files = {
    "index.html": new TextEncoder().encode("<!doctype html><title>g</title>"),
    "assets/heavy/big.bin": new Uint8Array(2048).fill(7),
    "assets/skins/a.png": new Uint8Array(256).fill(1),
    "game.js": new TextEncoder().encode("export default 1;\n".repeat(40)),
  };
  const zip = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
  const report = sizeReport(zip, {
    deferred: ["assets/heavy/"],
    demand: ["assets/skins/"],
  });
  assert.equal(report.archive, zip.byteLength);
  assert.equal(report.entries.length, 4);
  const byPath = Object.fromEntries(report.entries.map((e) => [e.path, e]));
  assert.equal(byPath["index.html"].category, "critical");
  assert.equal(byPath["game.js"].category, "critical");
  assert.equal(byPath["assets/heavy/big.bin"].category, "deferred");
  assert.equal(byPath["assets/skins/a.png"].category, "demand");
  for (const entry of report.entries) {
    assert.equal(entry.raw, files[entry.path].byteLength);
    assert.ok(entry.deflate > 0);
    assert.ok(entry.deflate <= entry.raw + 64);
  }
  const critical = report.entries
    .filter((e) => e.category === "critical")
    .reduce((sum, e) => sum + e.deflate, 0);
  assert.equal(report.critical, critical);
  assert.ok(report.critical < report.archive);
  assert.equal(
    sizeLog("demo-yandex", report),
    "size demo-yandex: archive=" +
      report.archive +
      " critical≈" +
      report.critical,
  );
});
