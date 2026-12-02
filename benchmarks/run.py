"""Build unchanged production core with -O2, measure in-process, retain raw data and hashes."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True, help='New output directory; existing data will not be overwritten')
args = parser.parse_args()
out = Path(args.output).resolve()
if out.exists() and any(out.iterdir()):
    raise SystemExit('Output directory is not empty; choose a new output directory')
out.mkdir(parents=True, exist_ok=True)
windows = os.name == 'nt'
candidates = ([os.environ['CXX']] if os.environ.get('CXX') else
              [shutil.which('g++')] + [str(Path(drive) / folder / 'bin/g++.exe')
               for drive in dict.fromkeys([ROOT.anchor, 'C:/'])
               for folder in ['msys64/ucrt64', 'msys64/mingw64', 'MinGW']])
compiler = next((c for c in candidates if c and Path(c).is_file()), None)
if not compiler:
    raise SystemExit('GCC not found: set CXX to the complete g++ executable path')
env = os.environ.copy()
env['PATH'] = str(Path(compiler).parent) + os.pathsep + env.get('PATH', '')
sources = ['benchmarks/performance.cpp', 'src/dag.cpp', 'src/graph.cpp', 'src/detector.cpp', 'src/cycle.cpp', 'src/data_io.cpp']
binary = ROOT / 'build' / ('performance.exe' if windows else 'performance')
binary.parent.mkdir(exist_ok=True)
flags = ['-std=c++11', '-O2', '-DNDEBUG', '-Wall', '-Wextra', '-Wpedantic', '-pipe', '-Iinclude']
objects = [Path('build') / ('benchmark_' + Path(source).stem + '.o') for source in sources]
commands = [[compiler, *flags, '-c', source, '-o', str(obj)] for source, obj in zip(sources, objects)]
commands.append([compiler, *map(str, objects), *(['-static'] if windows else []), '-o', str(binary.relative_to(ROOT))])
metadata = {
    'started_at': datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(),
    'platform': platform.platform(), 'cpu': platform.processor(), 'logical_cpus': os.cpu_count(),
    'python': sys.version, 'compiler': subprocess.check_output([compiler, '--version'], env=env, text=True).strip(),
    'commands': commands, 'git_head': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
    'git_status': subprocess.check_output(['git', 'status', '--short'], cwd=ROOT, text=True),
    'source_sha256': {p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest() for p in sources + ['include/arbitrage.h', 'benchmarks/run.py']},
    'method': '3 warmup calls, adaptive batch (target 10ms, maximum 4096 calls), 5 batches per seed, 3 fixed seeds; timing includes public API validation/copies/logs/recovery/evaluation; excludes graph generation, file IO, process launch and browser',
    'memory': 'Analytical storage estimate only; no measured RSS/peak-memory claim',
}
if windows:
    metadata['hardware'] = json.loads(subprocess.check_output(['powershell', '-NoProfile', '-Command',
        '$cpu=Get-CimInstance Win32_Processor; $ram=Get-CimInstance Win32_ComputerSystem; '
        '@{cpu=$cpu.Name; physical_cores=$cpu.NumberOfCores; logical_cpus=$cpu.NumberOfLogicalProcessors; ram_bytes=$ram.TotalPhysicalMemory} | ConvertTo-Json -Compress'], text=True, encoding='utf-8'))
for command in commands:
    subprocess.run(command, cwd=ROOT, env=env, check=True)
with (out / 'progress.log').open('w', encoding='utf-8') as log:
    proc = subprocess.Popen([str(binary), str(out / 'raw.csv')], cwd=ROOT, stdout=log, stderr=subprocess.PIPE, text=True)
    for line in proc.stderr:
        print(line, end='', flush=True)
        log.write(line)
        log.flush()
    if proc.wait() != 0:
        raise SystemExit('Benchmark failed; inspect progress.log')
metadata['finished_at'] = datetime.now(ZoneInfo('Asia/Shanghai')).isoformat()
metadata['binary_sha256'] = hashlib.sha256(binary.read_bytes()).hexdigest()
metadata['raw_sha256'] = hashlib.sha256((out / 'raw.csv').read_bytes()).hexdigest()
(out / 'environment.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding='utf-8')
with (out / 'raw.csv').open(newline='', encoding='utf-8') as f:
    rows = list(csv.DictReader(f))
groups = {}
keys = ['series', 'n', 'm', 'density_requested', 'density_actual', 'k', 'profitable', 'algorithm']
for row in rows:
    groups.setdefault(tuple(row[k] for k in keys), {}).setdefault(row['seed'], []).append(float(row['us_per_call']))
summary = []
for key, seeds in groups.items():
    assert len(seeds) == 3 and all(len(values) == 5 for values in seeds.values())
    medians = [statistics.median(values) for values in seeds.values()]
    all_values = [value for values in seeds.values() for value in values]
    summary.append({**dict(zip(keys, key)), 'seeds': 3, 'batches_per_seed': 5,
                    'median_us': statistics.median(medians), 'min_seed_median_us': min(medians),
                    'max_seed_median_us': max(medians), 'min_batch_us': min(all_values), 'max_batch_us': max(all_values)})
with (out / 'summary.csv').open('w', newline='', encoding='utf-8') as f:
    writer = csv.DictWriter(f, fieldnames=list(summary[0]))
    writer.writeheader()
    writer.writerows(summary)
assert len(rows) == 2250, len(rows)
assert len(summary) == 150, len(summary)
print(f'Validated {len(rows)} raw measurements; {len(summary)} summaries. Output: {out}', flush=True)
