#!/usr/bin/env node
import { createRequire } from "node:module";
import { inspectSDKFile } from "./build.mjs";

const require = createRequire(import.meta.url);
const { version: esbuild } = require("esbuild/package.json");

const versions = {
  node: process.versions.node,
  zlib: process.versions.zlib,
  esbuild,
};
console.log(JSON.stringify({ versions }));

for (const profile of ["solo", "social", "match"]) {
  const report = await inspectSDKFile("playgama", false, profile);
  console.log(
    JSON.stringify({
      target: "playgama",
      profile,
      bytes: report.bytes,
      gzip: report.gzip,
      inputs: report.inputs,
    }),
  );
}
