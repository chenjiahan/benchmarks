import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, hostname, release } from 'node:os';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const env = process.env;
const replicate = Number(env.REPLICATE);
const tools = { A: 'Rspack locked', B: 'Rspack main', C: 'Rolldown' };
const dirs = { A: realpathSync('node_modules/@rspack/cli'), B: realpathSync('upstream/packages/rspack-cli') };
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
  } else assert.equal(versions.A, '2.3.7');
  core('@rspack/binding');
  assert(Object.keys(core.cache).some(p => p.endsWith('.node') &&
    (id === 'B' ? p === resolve('upstream/crates/node_binding/rspack.linux-x64-gnu.node') : p.includes('binding-linux-x64-gnu'))));
  console.log(id, dir, cli.resolve('@rspack/core'), binding);
}
const samples = [];
const data = { replicate, versions, tools, node: process.version, host: hostname(), kernel: release(),
  cpu: cpus()[0].model, cores: cpus().length, sha: env.RSPACK_SHA, digest: env.RELEASE_DIGEST, bench: env.GITHUB_SHA, samples };
console.log(data);
const orders = ['ABC', 'BCA', 'CAB', 'CBA', 'ACB', 'BAC'];
const apps = ['10000', 'react-dashboard'];
if (replicate === 2) apps.reverse();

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
  const offset = (2 * (replicate - 1) + 3 * index) % orders.length;
  const block = orders.slice(offset).concat(orders.slice(0, offset));
  run(app, block[2], 0);
  const schedule = [...block, ...block.toReversed()];
  for (const [i, order] of schedule.entries()) run(app, order, i + 1);
  const rows = samples.filter(s => s.app === app && s.round);
  let summary = '### ' + app + ' · ' + data.cpu + '\n\n| Tool | Mean ms | Median ms | Mean peak MiB | JS bytes | JS gzip bytes |\n|---|---:|---:|---:|---:|---:|\n';
  for (const [id, label] of Object.entries(tools)) {
    const group = rows.filter(s => s.id === id).sort((a,b) => a.ms - b.ms);
    assert.equal(group.length, 12);
    const avg = key => group.reduce((a,s) => a + s[key], 0) / group.length;
    const { js, gzip } = group[0].output;
    summary += '| ' + [label, avg('ms').toFixed(1), ((group[5].ms + group[6].ms) / 2).toFixed(1), (avg('peakKiB') / 1024).toFixed(1), js, gzip].join(' | ') + ' |\n';
  }
  appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
}
