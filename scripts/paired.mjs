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
const counting = env.MEASURE_ALLOC === '1';
const tools = {
  D: 'Rspack 2.0.0', E: 'Rspack 2.3.0', A: 'Rspack 2.3.7',
  T: 'Rspack main 0c6ad4c', R: 'Rolldown 1.5.1',
};
const dirs = {
  D: realpathSync('scripts/releases/2.0.0/node_modules/@rspack/cli'),
  E: realpathSync('scripts/releases/2.3.0/node_modules/@rspack/cli'),
  A: realpathSync('node_modules/@rspack/cli'),
  T: realpathSync('builds/runtime-T/packages/rspack-cli'),
};
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const rolldown = createRequire(realpathSync('node_modules/rolldown/package.json'));
const versions = { R: json('node_modules/rolldown/package.json').version };
assert.equal(rolldown('@rolldown/binding-linux-x64-gnu/package.json').version, versions.R);
const hashes = { R: hash(rolldown.resolve('@rolldown/binding-linux-x64-gnu')) };
for (const [id, dir] of Object.entries(dirs)) {
  const cli = createRequire(dir + '/package.json');
  const core = createRequire(cli.resolve('@rspack/core'));
  const binding = core.resolve('@rspack/binding');
  versions[id] = json(dir + '/package.json').version;
  assert.equal(cli('@rspack/core/package.json').version, versions[id]);
  assert.equal(core('@rspack/binding/package.json').version, versions[id]);
  const root = resolve('builds/runtime-' + id);
  const fromSource = id === 'T';
  if (fromSource) {
    assert.equal(cli.resolve('@rspack/core/package.json'), resolve(root, 'packages/rspack/package.json'));
    assert.equal(binding, resolve(root, 'crates/node_binding/binding.js'));
  }
  const native = fromSource ? resolve(root, 'crates/node_binding/rspack.linux-x64-gnu.node')
    : createRequire(binding).resolve('@rspack/binding-linux-x64-gnu');
  core('@rspack/binding');
  assert(core.cache[native], 'Expected loaded native binding: ' + native);
  hashes[id] = hash(native);
  console.log(id, dir, cli.resolve('@rspack/core'), binding, native);
}
assert.deepEqual(versions, { D: '2.0.0', E: '2.3.0', A: '2.3.7', T: '2.4.0-beta.0', R: '1.5.1' });
assert.equal(new Set(Object.values(hashes)).size, 5);
const meterHashes = {};
if (counting) {
  for (const id of Object.keys(tools)) {
    meterHashes[id] = hash('meters/' + id + '.node');
    assert.notEqual(meterHashes[id], hashes[id]);
  }
  assert.equal(new Set(Object.values(meterHashes)).size, 5);
}
const samples = [];
const data = { counting, replicate, versions, hashes, meterHashes, tools, node: process.version, host: hostname(), kernel: release(),
  cpu: cpus()[0].model, cores: cpus().length, sha: env.LATEST, digest: readFileSync('builds/runtime-T/release-digest', 'utf8').trim(), bench: env.GITHUB_SHA, samples };
console.log(data);
// Williams design for the five minified builds.
const ids = 'DEATR';
const forward = Array.from(ids, (_, i) => [0, 1, 4, 2, 3].map(n => ids[(n + i) % 5]).join(''));
const orders = [...forward, ...forward.map(s => [...s].reverse().join(''))];
for (const x of ids) {
  for (let i = 0; i < ids.length; i++) assert.equal(orders.filter(o => o[i] === x).length, 2);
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
    const minify = true;
    const tool = id === 'R' ? 'rolldown' : 'rspack';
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
    const options = { cwd, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' };
    options.env = { ...env, BENCH_MINIFY: '1' };
    if (counting) {
      const key = id === 'R' ? 'NAPI_RS_NATIVE_LIBRARY_PATH' : 'RSPACK_BINDING';
      options.env[key] = resolve('meters', id + '.node');
    }
    const start = performance.now();
    const result = spawnSync('/usr/bin/time', ['-o', '/tmp/peak-kib', '-f', '%M', process.execPath, '--run', 'build:' + tool],
      options);
    const ms = performance.now() - start;
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    const peakKiB = Number(readFileSync('/tmp/peak-kib', 'utf8'));
    assert(peakKiB > 0);
    const output = sizes(dist);
    if (app === 'react-dashboard') assert(output.css && output.chunks >= 60);
    const sample = { app, round, order, position: order.indexOf(id) + 1, id, minify, output };
    if (counting) {
      const records = [...result.stderr.matchAll(/RSPACK_ALLOC (\d+) (\d+) (\d+) (\d+)/g)];
      assert.equal(records.length, 1, result.stderr);
      const [alloc, zeroed, realloc, bytes] = records[0].slice(1).map(Number);
      assert(alloc > 100000 && bytes > 1000000);
      Object.assign(sample, { alloc, zeroed, realloc, bytes, calls: alloc + zeroed + realloc });
    } else Object.assign(sample, { ms, peakKiB });
    console.log(app, round, order, id, sample.calls ?? ms.toFixed(1), output.js);
    samples.push(sample);
    writeFileSync('samples.json', JSON.stringify(data, null, 2));
  }
}

for (const [index, app] of apps.entries()) {
  for (const dir of ['@rspack', '.bin']) mkdirSync(resolve('apps', app, 'node_modules', dir), { recursive: true });
  const offset = (replicate - 1 + index * 3) % orders.length;
  const block = orders.slice(offset).concat(orders.slice(0, offset));
  if (replicate % 2 === 0) block.reverse();
  run(app, block[2], 0);
  for (const [i, order] of block.entries()) run(app, order, i + 1);
  const rows = samples.filter(s => s.app === app && s.round);
  let summary = '### ' + app + ' · ' + data.cpu + '\n\n' +
    (counting ? '| Version | Mean allocation calls | Mean requested MiB | JS bytes |' :
      '| Version | Mean ms | Mean peak MiB | JS bytes |') + '\n|---|---:|---:|---:|\n';
  for (const id of ids) {
    const label = tools[id];
    const group = rows.filter(s => s.id === id && s.minify);
    assert.equal(group.length, block.length);
    const avg = key => group.reduce((a,s) => a + s[key], 0) / group.length;
    const metrics = counting ? [Math.round(avg('calls')), (avg('bytes') / 1048576).toFixed(1)] :
      [avg('ms').toFixed(1), (avg('peakKiB') / 1024).toFixed(1)];
    summary += '| ' + [label, ...metrics, group[0].output.js].join(' | ') + ' |\n';
  }
  appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
}
