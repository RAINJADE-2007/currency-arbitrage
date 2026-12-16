"""Compare three separately built bridges, including process startup. Pure Python 3.9+."""
import argparse
from datetime import datetime
from decimal import Decimal, getcontext
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
getcontext().prec = 60
D = Decimal


def require(condition, message):
    if not condition:
        raise ValueError(message)


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sample():
    tokens = iter((ROOT / 'data/network_routes.txt').read_text(encoding='utf-8-sig').split())
    n, m = int(next(tokens)), int(next(tokens))
    names = [next(tokens) for _ in range(n)]
    ids = {name: i for i, name in enumerate(names)}
    return names, [(ids[next(tokens)], ids[next(tokens)], next(tokens)) for _ in range(m)]


def dense(n, mode):
    """Rational test prices. Known maxima and negative control do not require a solver."""
    edges = []
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            if mode == 'single':
                price = '1.01' if (i, j) == (0, 1) else '1'
            elif mode == 'mixed':
                # The two best edges are reciprocal, so 1.025^100 is both an upper bound and attainable.
                if {i, j} == {73, 81}:
                    price = '1.025'
                else:
                    k = (i * 2654435761 + j * 2246822519 + i * j * 7919) % 4001
                    price = str(D(98000 + k) / 100000)
            else:
                # Unit potentials 1 and 2. Every round trip of length L has product 0.997^L.
                price = str(D('0.997') * D(2) ** ((j % 2) - (i % 2)))
            edges.append((i, j, price))
    return ['C' + str(i) for i in range(n)], edges


def dead_end():
    # A dense acyclic component before a profitable isolated two-cycle. No other cycles exist.
    edges = [(i, j, '1.01') for i in range(20) for j in range(i + 1, 20)]
    edges.extend([(20, 21, '1.03'), (21, 20, '1')])
    return ['C' + str(i) for i in range(22)], edges


def close(left, right):
    return abs(D(left) - D(right)) <= max(D(1), abs(D(right))) * D('1e-11')


def check_route(route, graph, start, limit, simple):
    ids = route['edgeIds']
    require(1 <= len(ids) <= limit and len(ids) == len(route['steps']), 'Invalid path length')
    edges = graph[1]
    first = edges[ids[0]][0]
    require(start == -1 or start == first, 'Incorrect root')
    seen, vertex, amount = set(), first, D(100)
    for index, step in zip(ids, route['steps']):
        require(0 <= index < len(edges), 'Unknown edge')
        a, b, rate = edges[index]
        require(a == vertex == step['from'] and b == step['to'], 'Discontinuous path')
        if simple:
            require(a not in seen, 'Repeated vertex in simple cycle')
        seen.add(a)
        require(close(step['rate'], rate) and close(step['before'], amount), 'Bad conversion')
        vertex, amount = b, amount * D(rate)
        require(close(step['after'], amount), 'Bad step amount')
    require(first == vertex and close(amount, route['finalAmount']) and amount > D('100.00000001'),
            'Invalid recovered amount')
    return amount


def check_reply(case, graph, start, limit, reply):
    require(reply['status'] == 'Ok', f'{case} returned {reply.get("status")}')
    if 'routes' in reply:
        amounts = [check_route(route, graph, start, limit, True) for route in reply['routes']]
        require(all(a >= b or close(a, b) for a, b in zip(amounts, amounts[1:])), 'Ranking mismatch')
        if case == 'routes':
            require(not reply['truncated'] and len(amounts) == reply['found'] == 5, 'Expected five routes')
        if case == 'dense_search':
            require(reply['truncated'] and reply['scanned'] == 50000 and len(amounts) == 30, 'Cap mismatch')
        if case == 'dead_end' and not reply['truncated']:
            require(amounts == [D(103)] and reply['found'] == 1, 'Missed isolated two-cycle')
        return {k: reply[k] for k in ('truncated', 'scanned', 'found', 'numericSkipped')} | {'shown': len(amounts)}
    if case == 'mixed_loss':
        require(not reply['hasCandidate'], 'False positive in negative control')
        return {'hasCandidate': False}
    require(reply['hasCandidate'], 'Missed known optimum')
    amount = check_route(reply, graph, start, limit, False)
    expected = D(100) * (D('1.025') ** limit if case.startswith('mixed') else D('1.01') ** (limit // 2))
    require(close(amount, expected), 'Optimum mismatch')
    return {'steps': len(reply['steps']), 'finalAmount': reply['finalAmount']}


def measure(programs, rounds, case, action, graph, start, limit):
    names, edges = graph
    payload = ('\n'.join(['100', f'{start} {limit} 0', f'{len(names)} {len(edges)}', *names,
                          *[f'{a} {b} {rate}' for a, b, rate in edges]]) + '\n').encode()
    timings = {key: [] for key in programs}
    replies, results = {}, {}
    items = list(programs.items())
    for trial in range(1 + rounds):
        offset = trial % len(items)
        for key, executable in items[offset:] + items[:offset]:
            start_time = time.perf_counter_ns()
            completed = subprocess.run([str(executable), action], input=payload, capture_output=True,
                                       check=True, timeout=60, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            elapsed = (time.perf_counter_ns() - start_time) / 1e6
            reply = json.loads(completed.stdout)
            if trial == 0:
                replies[key] = reply
                results[key] = check_reply(case, graph, start, limit, reply)
            else:
                require(reply == replies[key], f'Unstable output in {case} / {key}')
                timings[key].append(round(elapsed, 5))
    require(replies['before'] == replies['before_o2'], 'Baseline flags changed results')
    if case == 'routes':
        require(replies['before']['routes'] == replies['after']['routes'], 'Five routes changed')
    if case == 'dead_end':
        require(not replies['after']['truncated'] and replies['after']['found'] == 1, 'Pruning check failed')
    medians = {key: statistics.median(rows) for key, rows in timings.items()}
    print(f"{case}: {medians}", flush=True)
    return dict(case=case, action=action, n=len(names), m=len(edges), start=start, K=limit,
                input_sha256=hashlib.sha256(payload).hexdigest(),
                edges_above_one=sum(D(e[2]) > 1 for e in edges), results=results,
                raw_ms=timings, median_ms=medians, identical_json=replies['before'] == replies['after'],
                relative_to_after={key: round(val / medians['after'], 4) for key, val in medians.items()})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('before', 'before-o2', 'after', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--rounds', type=int, default=9)
    args = parser.parse_args()
    require(args.rounds >= 3, 'At least three measured rounds are required')
    require(not args.output.exists(), 'Choose a new output filename')
    programs = {key: getattr(args, key).resolve(strict=True) for key in ('before', 'before_o2', 'after')}
    evidence = {
        'started_at': datetime.now().astimezone().isoformat(),
        'python': sys.version, 'benchmark_sha256': file_hash(Path(__file__)),
        'binary_sha256': {key: file_hash(path) for key, path in programs.items()},
        'method': ('One warmup per version then rotated order. Milliseconds include process creation, input, '
                   'native parsing and computation, serialization, pipe reads and exit. No HTTP or browser.'),
        'rounds': args.rounds, 'cases': [],
    }
    for config in [
        ('routes', 'search', sample(), -1, 19),
        ('dense_search', 'search', dense(10, 'single'), -1, 10),
        ('dead_end', 'search', dead_end(), -1, 22),
        ('dense_single', 'dag', dense(100, 'single'), 0, 100),
        ('dense_all', 'dag', dense(100, 'single'), -1, 100),
        ('mixed_single', 'dag', dense(100, 'mixed'), 73, 100),
        ('mixed_all', 'dag', dense(100, 'mixed'), -1, 100),
        ('mixed_loss', 'dag', dense(100, 'loss'), -1, 100),
    ]:
        evidence['cases'].append(measure(programs, args.rounds, *config))
    evidence['finished_at'] = datetime.now().astimezone().isoformat()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as target:
        json.dump(evidence, target, ensure_ascii=False, indent=2)
        target.write('\n')


if __name__ == '__main__':
    main()
