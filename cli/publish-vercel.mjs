import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify, isDeepStrictEqual } from "node:util";

export async function outputHashes(root, folder = "") {
  const files = {};
  for (const entry of await readdir(join(root, folder), {
    withFileTypes: true,
  })) {
    const name = folder + entry.name;
    if (entry.isDirectory())
      Object.assign(files, await outputHashes(root, name + "/"));
    else if (entry.isFile())
      files[name] = createHash("sha1")
        .update(await readFile(join(root, name)))
        .digest("hex");
    else throw Error("Unsafe Vercel output " + name);
  }
  return files;
}

export function deploymentHashes(tree) {
  let children = tree;
  for (const name of ["src", ".vercel", "output"]) {
    children = children.find((entry) => entry.name === name)?.children;
    if (!children) throw Error("Expected Vercel prebuilt output");
  }
  const files = {};
  function visit(nodes, path) {
    for (const node of nodes) {
      const name = path + node.name;
      if (node.type === "directory") visit(node.children, name + "/");
      else if (node.type === "file" && node.uid) files[name] = node.uid;
      else throw Error("Unknown Vercel file " + name);
    }
  }
  visit(children, "");
  return files;
}

export async function connect(site, cwd) {
  const { vercel, account } = JSON.parse(await readFile(site.link, "utf8"));
  if (
    vercel.projectName !== site.project ||
    !vercel.projectId ||
    !vercel.orgId ||
    !account
  )
    throw Error("Check the local Vercel project link and R2 account");
  await mkdir(join(cwd, ".vercel"));
  if (site.projectRoot)
    await mkdir(join(cwd, site.projectRoot), { recursive: true });
  await writeFile(join(cwd, ".vercel/project.json"), JSON.stringify(vercel));
  async function run(cmd, args, env = process.env) {
    const result = await promisify(execFile)(cmd, args, {
      cwd,
      env,
      timeout: 300000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return result.stdout.trim();
  }
  const vc = (...args) => run("vercel", args);
  const cf = async (args) =>
    JSON.parse(
      await run("cf", args, { ...process.env, CLOUDFLARE_ACCOUNT_ID: account }),
    );
  async function inspect(url = new URL(site.origin).hostname) {
    const info = JSON.parse(await vc("inspect", url, "--json"));
    if (
      !info.id ||
      info.name !== site.project ||
      info.readyState !== "READY" ||
      info.target !== "production"
    )
      throw Error("Unexpected project or deployment status for " + url);
    return info.id;
  }
  async function hashes(id) {
    return deploymentHashes(
      JSON.parse(await vc("api", "/v6/deployments/" + id + "/files")),
    );
  }
  return { inspect, hashes, cf, vc };
}

export async function promote(cloud, previous, expected) {
  const url = await cloud.vc(
    "deploy",
    "--prebuilt",
    "--prod",
    "--skip-domain",
    "--yes",
  );
  if (!/^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(url))
    throw Error("Unexpected deployment URL");
  console.log("Staged", url);
  const staged = await cloud.inspect(url);
  if (!isDeepStrictEqual(await cloud.hashes(staged), expected))
    throw Error("Staged deployment files differ from the verified catalogue");
  if ((await cloud.inspect()) !== previous)
    throw Error(
      "Production changed during publication. Rebuild against the latest catalogue.",
    );
  await cloud.vc("promote", url, "--yes");
  if ((await cloud.inspect()) !== staged)
    throw Error("Check domain assignment for " + url);
  console.log("Promoted", staged);
}
