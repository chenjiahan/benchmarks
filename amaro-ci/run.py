import itertools
import json
import os
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import tempfile
import time

root = Path.cwd()
work = Path(tempfile.mkdtemp())
versions = ['1.3.0', '2.0.0', '2.0.1']
orders = list(itertools.permutations(versions))
replica = int(os.environ.get('REPLICA', 1))
os.environ.update(CORPUS=str(root / 'corpus/packages/core/src'), NODE_DISABLE_COMPILE_CACHE='1')
npm = ['npm', '--no-audit', '--no-fund', '--ignore-scripts', '--registry=https://registry.npmjs.org']
results = {v: {} for v in versions}


def run(args, cwd):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def timed(args, cwd, expected=None):
    start = time.perf_counter_ns()
    output = run(args, cwd)
    elapsed = (time.perf_counter_ns() - start) / 1e6
    if expected is not None and output != expected:
        raise ValueError((args, expected, output))
    return elapsed


def order(i):
    return orders[(i + (replica - 1) * 2) % len(orders)]


for v in versions:
    cwd = work / v
    cwd.mkdir()
    (cwd / 'package.json').write_text(json.dumps({'private': True, 'type': 'module', 'dependencies': {'amaro': v}}))
    run(npm + ['install', '--cache', str(cwd / 'warm')], cwd)
    info, = json.loads(run(npm + ['pack', 'amaro@' + v, '--json'], cwd))
    modules = cwd / 'node_modules'
    results[v]['size'] = dict(tarball=info['size'], unpacked=info['unpackedSize'],
                              installed=sum(p.stat().st_size for p in modules.rglob('*') if p.is_file()))
    (cwd / 'tiny.ts').write_text('const value: number = 42; console.log(value);')
    imports = []
    for i in range(100):
        (cwd / f'm{i}.ts').write_text(f'export const v{i}: number = {i};')
        imports.append(f'import {{ v{i} }} from "./m{i}.ts";')
    (cwd / 'graph.ts').write_text('\n'.join(imports) + '\nconsole.log(' + '+'.join(f'v{i}' for i in range(100)) + ');')

startup = {
    'node': (['node', '-e', ''], ''),
    'require': (['node', '-e', 'require("amaro")'], ''),
    'firstStrip': (['node', '-e', 'console.log(require("amaro").transformSync("const n: number = 42", {mode:"strip-only"}).code.trimEnd().endsWith("42"))'], 'true'),
    'loaderTiny': (['node', '--import=amaro/strip', 'tiny.ts'], '42'),
    'loaderGraph': (['node', '--import=amaro/strip', 'graph.ts'], '4950'),
}
for metric, (args, expected) in startup.items():
    for i in range(-2, 18):
        for v in order(i):
            elapsed = timed(args, work / v, expected)
            if i >= 0:
                results[v].setdefault(metric, []).append(elapsed)
    print('Finished', metric, flush=True)

for metric in ['small', 'large', 'corpus']:
    for i in range(6):
        for v in order(i):
            output = run(['node', str(root / 'amaro-ci/steady.cjs'), metric], work / v)
            results[v].setdefault(metric, []).append(json.loads(output))
    print('Finished', metric, flush=True)

for metric in ['coldInstall', 'warmInstall']:
    for i in range(6):
        for v in order(i):
            cwd = work / v
            shutil.rmtree(cwd / 'node_modules')
            cache = cwd / ('warm' if metric == 'warmInstall' else f'cold-{i}')
            offline = ['--offline'] if metric == 'warmInstall' else []
            elapsed = timed(npm + ['ci', '--cache', str(cache)] + offline, cwd)
            results[v].setdefault(metric, []).append(elapsed)
    print('Finished', metric, flush=True)

out = dict(replica=replica, node=run(['node', '-v'], root), npm=run(['npm', '-v'], root),
           os=platform.platform(), cpu=run(['lscpu'], root), results=results)
(root / 'results.json').write_text(json.dumps(out, indent=2))
for v, data in results.items():
    for metric, samples in data.items():
        if metric in ['small', 'large', 'corpus']:
            samples = [statistics.median(s['samples']) for s in samples]
        print(v, metric, statistics.median(samples) if isinstance(samples, list) else samples)
