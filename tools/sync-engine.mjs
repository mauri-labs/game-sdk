// Keep browser builds independent of a Rust checkout. Only import the public
// profile module and its license from the exact source revision.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [repo, revision] = process.argv.slice(2);
const dir = new URL('../sdk/engine/', import.meta.url);
const pin = new URL('source.json', dir);
const sources = { 'adaptive-profile.mjs': 'web/adaptive-profile.mjs', LICENSE: 'LICENSE' };
const expected = revision ? null : JSON.parse(readFileSync(pin));
const commit = revision ?? expected.commit;
if (!/^[a-f0-9]{40}$/.test(commit) || (revision && !repo))
  throw Error('Use node tools/sync-engine.mjs [ENGINE_CHECKOUT [FULL_COMMIT]]');
const files = {};
for (const [name, source] of Object.entries(sources)) {
  const target = new URL(name, dir);
  const bytes = repo
    ? execFileSync('git', ['-C', repo, 'show', commit + ':' + source])
    : readFileSync(target);
  files[name] = createHash('sha256').update(bytes).digest('hex');
  if (revision) writeFileSync(target, bytes);
  else if (expected.files[name] !== files[name] || !readFileSync(target).equals(bytes))
    throw Error('Outdated Engine snapshot: ' + name);
}
if (revision) writeFileSync(pin, JSON.stringify({commit, files}, null, 2) + '\n');
console.log('mauri-labs/engine', commit);
