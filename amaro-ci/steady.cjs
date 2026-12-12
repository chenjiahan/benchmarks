const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createRequire } = require('node:module');
const { transformSync } = createRequire(path.resolve('package.json'))('amaro');
const root = process.env.CORPUS;
const excluded = new Set(['server/runner/basic.ts', 'server/runner/index.ts', 'server/runner/type.ts']);
const fixtures = fs.readdirSync(root, { recursive: true })
  .filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts') && !excluded.has(file))
  .sort().map(filename => ({
    filename,
    source: fs.readFileSync(path.join(root, filename), 'utf8'),
  }));
const largest = fixtures.reduce((a, b) => a.source.length > b.source.length ? a : b);
const small = { filename: 'small.ts', source: 'export const add = (a: number, b: number): number => a + b;' };
const [files, repetitions] = {
  small: [[small], 5000],
  large: [[largest], 8],
  corpus: [fixtures, 1],
}[process.argv[2]];
let checksum = 0;
function batch() {
  for (let i = 0; i < repetitions; ++i) {
    for (const { filename, source } of files) {
      const { code } = transformSync(source, { filename, mode: 'strip-only' });
      checksum += code.length;
    }
  }
}
for (let i = 0; i < 4; ++i) batch();
const samples = [];
for (let i = 0; i < 9; ++i) {
  const start = performance.now();
  batch();
  samples.push((performance.now() - start) / repetitions);
}
if (!checksum) throw new Error('No output');
console.log(JSON.stringify({ samples, rssKiB: process.resourceUsage().maxRSS, count: files.length,
  bytes: files.reduce((n, f) => n + Buffer.byteLength(f.source), 0), largest: largest.filename }));
