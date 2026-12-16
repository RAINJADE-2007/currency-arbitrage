"""Run 11 classroom settings and independent small-graph exhaustions against a built B bridge.
Python 3.9+ standard library. Prints JSON only on success. No write or network access.
"""
import argparse
import hashlib
import itertools
import json
import random
import subprocess
from decimal import Decimal as D, getcontext
from pathlib import Path

getcontext().prec = 60
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("project", nargs="?", default=Path(__file__).resolve().parents[1], type=Path, help="B root with data/classroom and build/arbitrage_web[.exe]")
parser.add_argument("--program", type=Path, help="override path to an already-built bridge")
args = parser.parse_args()
root = args.project.resolve()
exe = args.program or root / "build/arbitrage_web.exe"
if args.program is None and not exe.exists():
    exe = exe.with_suffix("")
exe = exe.resolve(strict=True)
EPS = D("1e-10")
logs = []


def check(ok, context):
    if not ok:
        raise AssertionError(context)


def run(action, data):
    reply = subprocess.run([str(exe), action], input=data.encode("utf-8"),
                           capture_output=True, check=True, timeout=12,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return json.loads(reply.stdout)


def solve(action, names, edges, start, k, fee):
    fields = ["100"]
    if action in ("dag", "search"):
        fields.append(f"{start} {k} {fee}")
    fields.extend([f"{len(names)} {len(edges)}", *names])
    fields.extend(f"{u} {v} {rate}" for u, v, rate in edges)
    return run(action, "\n".join(fields) + "\n")


def verify_path(result, edges, start, k, fee, simple=False):
    ids, steps = result["edgeIds"], result["steps"]
    check(0 < len(ids) == len(steps) <= k, result)
    source = here = edges[ids[0]][0]
    check(start < 0 or source == start, result)
    seen = set()
    amount = D(100)
    for index, step in zip(ids, steps):
        check(0 <= index < len(edges), result)
        u, v, rate = edges[index]
        check(here == u == step["from"] and v == step["to"], result)
        check(not simple or u not in seen, result)
        seen.add(u)
        here = v
        exact_rate = D(rate) * (100 - fee) / 100
        check(abs(D(step["rate"]) - exact_rate) < D("1e-10"), result)
        check(abs(D(step["before"]) - amount) < D("1e-8"), result)
        amount *= exact_rate
        check(abs(D(step["after"]) - amount) < D("1e-8"), result)
    check(here == source and amount > 100 * (1 + EPS), result)
    check(abs(D(result["finalAmount"]) - amount) < D("1e-8"), result)
    return amount


def classroom():
    settings = [(1, 3, 0, "USD", "100.8"), (2, 3, 0, "USD", None),
                (3, 3, 0, "USD", "103.68"), (3, 3, 2, "USD", None),
                (4, 2, 0, "USD", "100.8"), (4, 3, 0, "USD", "104"),
                (4, 6, 0, "USD", "108.16"), (5, 3, 0, "USD", None),
                (5, 3, 0, "*", "120"), (6, 3, 0, "USD", None),
                (6, 4, 0, "USD", "103.68")]
    graphs = {}
    for num, k, fee, code, target in settings:
        if num not in graphs:
            path, = sorted((root / "data/classroom").glob(f"{num:02}_*.txt"))
            data = path.read_text(encoding="utf-8-sig")
            check(run("parse", data)["status"] == "Ok", path)
            words = iter(data.split())
            n, m = int(next(words)), int(next(words))
            names = [next(words) for _ in range(n)]
            edges = [(names.index(next(words)), names.index(next(words)), next(words)) for _ in range(m)]
            check(next(words, None) is None, path)
            graphs[num] = (path.name, names, edges)
        filename, names, edges = graphs[num]
        start = -1 if code == "*" else names.index(code)
        res = solve("dag", names, edges, start, k, fee)
        check(res["status"] == "Ok" and res["hasCandidate"] == (target is not None), (num, res))
        if target:
            check(verify_path(res, edges, start, k, fee) == D(target), (num, res))
        logs.append(dict(file=filename, start=code, K=k, fee_percent=fee, expected=target,
                         reported_final=res.get("finalAmount"), passed=True))


# Deliberately enumerate tuples of intermediate vertices, independent of both C++ algorithms.
def exhaustive(n, edges, start, k, fee, simple=False):
    rates = {(u, v): D(rate) * (100-fee) / 100 for u, v, rate in edges}
    wins = []
    for source in (range(n) if start == -1 else (start,)):
        available = [v for v in range(n) if v != source and (start != -1 or v > source)]
        for length in range(1, k+1):
            paths = (itertools.permutations(available, length-1) if simple else
                     itertools.product(range(n), repeat=length-1))
            for middle in paths:
                path = (source, *middle, source)
                amount = D(100)
                for a, b in zip(path, path[1:]):
                    if (a, b) not in rates:
                        break
                    amount *= rates[a, b]
                else:
                    if amount > 100*(1+EPS):
                        wins.append(amount)
    return sorted(wins, reverse=True)


def small_graphs():
    seed = 20261216
    gen = random.Random(seed)
    profit_counts = dict(dag=0, search=0, analyze=0)
    total = 100
    digest = hashlib.sha256()
    for i in range(total):
        n = 1+i%5
        names = [f"C{j}" for j in range(n)]
        edges = [(u, v, str(D(gen.choice((65, 80, 92, 98, 100, 101, 110, 125, 140)))/100))
                 for u in range(n) for v in range(n) if gen.random() < 0.48]
        gen.shuffle(edges)
        start = -1 if i%2 == 0 else gen.randrange(n)
        k = gen.randint(1, 6)
        fee = gen.choice((0, 0, 1, 3))
        digest.update(json.dumps([names, edges, start, k, fee]).encode())
        for action in ("dag", "search", "analyze"):
            s, bound, f = (-1, n, 0) if action == "analyze" else (start, k, fee)
            wins = exhaustive(n, edges, s, bound, f, simple=action != "dag")
            res = solve(action, names, edges, s, bound, f)
            context = (i, action, edges, s, bound, f, wins, res)
            check(res["status"] == "Ok", context)
            profit_counts[action] += int(bool(wins))
            if action == "search":
                check(not res["truncated"] and res["numericSkipped"] == 0, context)
                actual = [verify_path(r, edges, s, bound, f, True) for r in res["routes"]]
                check(actual == wins[:30] and res["found"] == len(wins), context)
                check(len({tuple(r["edgeIds"]) for r in res["routes"]}) == len(actual), context)
            else:
                check(res["hasCandidate"] == bool(wins), context)
                if wins:
                    actual = verify_path(res, edges, s, bound, f, action == "analyze")
                    check(actual == wins[0] if action == "dag" else actual in wins, context)
    return dict(seed=seed, n_range=[1, 5], K_range_dag_search=[1, 6],
                graph_count=total, graph_inputs_sha256=digest.hexdigest(),
                calls_checked=3*total, profitable_cases=profit_counts,
                rates="0.65,0.80,0.92,0.98,1.00,1.01,1.10,1.25,1.40", passed=True)


classroom()
summary = small_graphs()
print(json.dumps(dict(bridge_sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),
                      classroom=logs, random_graphs=summary), indent=2, ensure_ascii=False))
