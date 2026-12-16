"""Read-only verification of the 2026-12-16 records. Python 3.9+ standard library."""
import argparse
from collections import defaultdict
import csv
import hashlib
import json
import math
from pathlib import Path
from statistics import median
import struct

ROOT = Path(__file__).resolve().parents[1]
PERF = ROOT / 'docs/performance/2026-12-16'
RUN = ROOT / 'docs/optimization/2026-12-16'


def require(ok, what):
    if not ok:
        raise ValueError(str(what))


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def check_hash(path, expected):
    require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, f'Hash mismatch: {path.name}')


def check_median(samples, count, expected):
    require(len(samples) == count and all(math.isfinite(x) and x > 0 for x in samples), 'Invalid samples')
    require(math.isclose(median(samples), expected, rel_tol=1e-8), 'Median mismatch')


def check_performance():
    env = read(PERF / 'environment.json')
    for path, digest in env['source_sha256'].items():
        target = (ROOT / path).resolve()
        require(ROOT in target.parents, 'Invalid inventory path')
        check_hash(target, digest)
    check_hash(PERF / 'raw.csv', env['raw_sha256'])
    validation = read(PERF / 'analysis-validation.json')
    check_hash(ROOT / 'benchmarks/analyze.py', validation['analyzer_sha256'])
    require(validation['all_passed'] and validation['raw_rows'] == 2250 and validation['summary_rows'] == 150,
            'Analysis record mismatch')

    def key(row):
        return tuple(row[k] for k in ('series', 'n', 'm', 'density_requested', 'k', 'profitable', 'algorithm'))

    groups = defaultdict(lambda: defaultdict(dict))
    with (PERF / 'raw.csv').open(encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    require(len(rows) == 2250, 'Raw count')
    for row in rows:
        expected = row['profitable'] == '1' and (row['algorithm'] == 'bf_pipeline' or int(row['k']) >= 2)
        require(row['found'] == str(int(expected)), row)
        trials = groups[key(row)][int(row['seed'])]
        sample = float(row['us_per_call'])
        require(math.isfinite(sample) and sample > 0 and 0 < int(row['iterations']) <= 4096, row)
        trials[int(row['repeat'])] = sample
    require(len(groups) == 150, 'Group count')
    with (PERF / 'summary.csv').open(encoding='utf-8-sig', newline='') as f:
        for row in csv.DictReader(f):
            seeds = groups.pop(key(row))
            require(set(seeds) == {20261202, 20261203, 20261204}, row)
            require(all(set(trials) == {1, 2, 3, 4, 5} for trials in seeds.values()), row)
            check_median([median(trials.values()) for trials in seeds.values()], 3, float(row['median_us']))
    require(not groups, 'Missing summaries')
    print('Core: source hashes, 2,250 timings, classifications and 150 recomputed medians passed.')


def check_comparisons(binary):
    versions, http, memory = (read(RUN / x) for x in ('versions.json', 'http.json', 'memory.json'))
    hashes = versions['binary_sha256']
    if binary:
        check_hash(binary, hashes['after'])
    check_hash(ROOT / 'benchmarks/compare_versions.py', versions['benchmark_sha256'])
    check_hash(ROOT / 'benchmarks/http.mjs', http['script_sha256'])
    check_hash(ROOT / 'benchmarks/peak_memory.py', memory['script_sha256'])
    require(versions['benchmark_sha256'] == memory['inputs_sha256'], 'Generator versions differ')
    cases = {item['case']: item for item in versions['cases']}
    require(len(cases) == 8 and versions['rounds'] == 9, 'Process count')
    for case in cases.values():
        for version in ('before', 'before_o2', 'after'):
            check_median(case['raw_ms'][version], 9, case['median_ms'][version])
            ratio = case['median_ms'][version] / case['median_ms']['after']
            require(round(ratio, 4) == case['relative_to_after'][version], 'Speed ratio')
        if case['action'] == 'dag':
            require(case['identical_json'], case['case'])
    dead = cases['dead_end']['results']
    require(dead['before']['truncated'] and not dead['after']['truncated']
            and dead['after']['found'] == 1 and dead['after']['scanned'] == 193, 'Return reachability')
    require(cases['routes']['results']['after']['found'] == 5, 'Demo graph')
    for k in ('before', 'after'):
        row = http['data'][k]
        require(row['binary_sha256'] == hashes[k], 'HTTP binary differs')
        for task in ('search', 'batch'):
            check_median(row[task + '_ms'], 9, row['median_' + task + '_ms'])
    check_hash(ROOT / 'web/server.js', http['data']['after']['server_sha256'])
    check_hash(ROOT / 'web/native-engine.js', http['data']['after']['engine_sha256'])
    require(memory['rounds'] == 7 and len({r['case'] for r in memory['cases']}) == 5, 'Memory count')
    for row in memory['cases']:
        require(row['input_sha256'] == cases[row['case']]['input_sha256'], 'Memory input differs')
        for k in ('before_o2', 'after'):
            require(memory['binary_sha256'][k] == hashes[k], 'Memory binary differs')
            check_median(row['raw_bytes'][k], 7, row['median_bytes'][k])
    print('Comparisons: 8 process cases, 2 HTTP tasks and 5 peak working set cases passed.')
    return hashes['after']


def check_examples(digest):
    oracle = read(RUN / 'oracle.json')
    require(oracle['bridge_sha256'] == digest, 'Oracle binary differs')
    small = oracle['random_graphs']
    require(small['graph_count'] == 100 and small['calls_checked'] == 300 and small['passed'], 'Small graphs')
    require(len(oracle['classroom']) == 11 and all(c['passed'] for c in oracle['classroom']), 'Classroom cases')
    report = (RUN / 'report.txt').read_text(encoding='utf-8-sig')
    graph = (ROOT / 'data/network_routes.txt').read_text(encoding='utf-8-sig')
    require(report.rstrip().endswith(graph.rstrip()) and '206.105' in report and 'USD → CAD → USD' in report,
            'Saved report and graph')
    for name in ('network', 'triangular', 'six-steps', 'selected'):
        raw = (RUN / (name + '.png')).read_bytes()
        require(raw.startswith(b'\x89PNG\r\n\x1a\n') and min(struct.unpack('>II', raw[16:24])) >= 900, name)
    print('Examples: recorded oracle, four PNG headers and exported calculation text passed.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', type=Path, help='Also require the exact Windows release bridge SHA-256')
    args = parser.parse_args()
    check_performance()
    check_examples(check_comparisons(args.binary))
