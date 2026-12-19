import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { cpus, hostname, release } from 'node:os';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const env = process.env;
const replicate = Number(env.REPLICATE);
const tools = {
  D: 'Rspack 2.0.0', A: 'Rspack 2.3.7', E: 'Rspack 2.4.0-beta.0 (npm)',
  B: 'Rspack main 8af63a5', C: 'Rolldown 1.5.1',
};
const dirs = {
  A: realpathSync('node_modules/@rspack/cli'),
  B: realpathSync('upstream/packages/rspack-cli'),
  D: realpathSync('scripts/releases/2.0.0/node_modules/@rspack/cli'),
  E: realpathSync('scripts/releases/2.4.0-beta.0/node_modules/@rspack/cli'),
};
const hashes = {};
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const versions = { C: json('node_modules/rolldown/package.json').version };
assert.equal(versions.C, '1.5.1');
for (const [id, dir] of Object.entries(dirs)) {
  const cli = createRequire(dir + '/package.json');
  const core = createRequire(cli.resolve('@rspack/core'));
  const binding = core.resolve('@rspack/binding');
  versions[id] = json(dir + '/package.json').version;
  assert.equal(cli('@rspack/core/package.json').version, versions[id]);
  assert.equal(core('@rspack/binding/package.json').version, versions[id]);
  if (id === 'B') {
    assert.equal(cli.resolve('@rspack/core/package.json'), resolve('upstream/packages/rspack/package.json'));
    assert.equal(binding, resolve('upstream/crates/node_binding/binding.js'));
  }
  const native = id === 'B' ? resolve('upstream/crates/node_binding/rspack.linux-x64-gnu.node')
    : createRequire(binding).resolve('@rspack/binding-linux-x64-gnu');
  core('@rspack/binding');
  assert(core.cache[native], 'Expected loaded native binding: ' + native);
  hashes[id] = createHash('sha256').update(readFileSync(native)).digest('hex');
  console.log(id, dir, cli.resolve('@rspack/core'), binding, native);
}
assert.deepEqual(versions, { A: '2.3.7', B: '2.4.0-beta.0', C: '1.5.1', D: '2.0.0', E: '2.4.0-beta.0' });
assert.equal(new Set(Object.values(hashes)).size, 4);
const samples = [];
const data = { replicate, versions, hashes, tools, node: process.version, host: hostname(), kernel: release(),
  cpu: cpus()[0].model, cores: cpus().length, sha: env.RSPACK_SHA, digest: env.RELEASE_DIGEST, bench: env.GITHUB_SHA, samples };
console.log(data);
// Williams design for five treatments, including the mirror of each sequence.
const ids = 'ABCDE';
const forward = Array.from(ids, (_, i) => [0, 1, 4, 2, 3].map(n => ids[(n + i) % 5]).join(''));
const orders = [...forward, ...forward.map(s => [...s].reverse().join(''))];
for (const x of ids) {
  for (let i = 0; i < 5; i++) assert.equal(orders.filter(o => o[i] === x).length, 2);
  for (const y of ids) {
    if (x === y) continue;
    assert.equal(orders.filter(o => o.includes(x + y)).length, 2);
    assert.equal(orders.filter(o => o.indexOf(x) < o.indexOf(y)).length, 5);
  }
}
const apps = ['10000', 'react-dashboard'];
if (replicate % 2 === 0) apps.reverse();

function sizes(dist) {
  const result = { js: 0, gzip: 0, css: 0, map: 0, chunks: 0 };
  for (const file of readdirSync(dist, { recursive: true })) {
    const match = file.match(/\.(js|css|map)$/);
    if (!match) continue;
    const bytes = readFileSync(resolve(dist, file));
    result[match[1]] += bytes.length;
    if (match[1] === 'js') {
      result.chunks++;
      result.gzip += gzipSync(bytes).length;
    }
  }
  assert(result.js && result.map);
  return result;
}

function run(app, order, round) {
  const cwd = resolve('apps', app);
  const nm = resolve(cwd, 'node_modules');
  for (const id of order) {
    const tool = id === 'C' ? 'rolldown' : 'rspack';
    const dist = resolve(cwd, 'dist-' + tool);
    rmSync(dist, { recursive: true, force: true });
    if (tool === 'rspack') {
      // Both the CLI entry point and the config import must use the same version.
      for (const [link, target] of [['@rspack/cli', dirs[id]], ['.bin/rspack', dirs[id] + '/bin/rspack.js']]) {
        rmSync(resolve(nm, link), { force: true });
        symlinkSync(target, resolve(nm, link));
      }
      // Resolve in a fresh process, like the CLI. Node caches previous symlink targets.
      const pkg = execFileSync(process.execPath, ['-p', "require.resolve('@rspack/cli/package.json')"], { cwd, encoding: 'utf8' });
      assert.equal(pkg.trim(), dirs[id] + '/package.json');
      assert.equal(realpathSync(resolve(nm, '.bin/rspack')), dirs[id] + '/bin/rspack.js');
    }
    const start = performance.now();
    const result = spawnSync('/usr/bin/time', ['-o', '/tmp/peak-kib', '-f', '%M', process.execPath, '--run', 'build:' + tool],
      { cwd, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    const ms = performance.now() - start;
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    const peakKiB = Number(readFileSync('/tmp/peak-kib', 'utf8'));
    assert(peakKiB > 0);
    const output = sizes(dist);
    if (app === 'react-dashboard') assert(output.css && output.chunks >= 60);
    const sample = { app, round, order, position: order.indexOf(id) + 1, id, ms, peakKiB, output };
    console.log(app, round, order, id, ms.toFixed(1), peakKiB, output.js);
    samples.push(sample);
    writeFileSync('samples.json', JSON.stringify(data, null, 2));
  }
}

for (const [index, app] of apps.entries()) {
  for (const dir of ['@rspack', '.bin']) mkdirSync(resolve('apps', app, 'node_modules', dir), { recursive: true });
  const offset = (2 * ((replicate - 1) % 2) + 3 * index) % orders.length;
  const block = orders.slice(offset).concat(orders.slice(0, offset));
  const schedule = replicate > 2 ? block.toReversed() : block;
  run(app, schedule[2], 0);
  for (const [i, order] of schedule.entries()) run(app, order, i + 1);
  const rows = samples.filter(s => s.app === app && s.round);
  let summary = '### ' + app + ' · ' + data.cpu + '\n\n| Tool | Mean ms | Median ms | Mean peak MiB | JS bytes | JS gzip bytes |\n|---|---:|---:|---:|---:|---:|\n';
  for (const [id, label] of Object.entries(tools)) {
    const group = rows.filter(s => s.id === id).sort((a,b) => a.ms - b.ms);
    assert.equal(group.length, 10);
    const avg = key => group.reduce((a,s) => a + s[key], 0) / group.length;
    const { js, gzip } = group[0].output;
    summary += '| ' + [label, avg('ms').toFixed(1), ((group[4].ms + group[5].ms) / 2).toFixed(1), (avg('peakKiB') / 1024).toFixed(1), js, gzip].join(' | ') + ' |\n';
  }
  appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
}
