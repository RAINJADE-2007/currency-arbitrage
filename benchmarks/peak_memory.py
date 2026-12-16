"""Measure peak working sets of the Windows bridges in fresh processes. CPython 3.9+."""
import argparse
import ctypes as ct
from ctypes import wintypes as wt
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import platform
import statistics
import subprocess
import sys

from compare_versions import check_reply, dense, file_hash, require, sample


class ProcessMemoryCounters(ct.Structure):
    _fields_ = [('cb', wt.DWORD), ('PageFaultCount', wt.DWORD)] + [
        (name, ct.c_size_t) for name in (
            'PeakWorkingSetSize', 'WorkingSetSize', 'QuotaPeakPagedPoolUsage',
            'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage', 'QuotaNonPagedPoolUsage',
            'PagefileUsage', 'PeakPagefileUsage')]


def measure(exe, action, payload, get_counters):
    # Only query this child, while Popen still owns the process handle. The OS
    # retains the lifetime peak after exit, even for a very short-lived bridge.
    with subprocess.Popen([str(exe), action], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW) as child:
        try:
            response, error = child.communicate(payload, timeout=60)
        except subprocess.TimeoutExpired:
            child.kill()
            child.communicate()
            raise
        require(child.returncode == 0, f'Bridge failed: {error[:100]!r}')
        counters = ProcessMemoryCounters()
        counters.cb = ct.sizeof(counters)
        if not get_counters(int(child._handle), ct.byref(counters), counters.cb):
            raise ct.WinError(ct.get_last_error())
        peak = counters.PeakWorkingSetSize
        require(peak > 0, 'Peak working set was unavailable')
        return peak, json.loads(response)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--after', type=Path, default=Path('build/arbitrage_web.exe'))
    parser.add_argument('--before-o2', type=Path, help='Optional old bridge built with -O2')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--rounds', type=int, default=7)
    args = parser.parse_args()
    if sys.platform != 'win32' or sys.implementation.name != 'cpython':
        parser.error('This optional experiment uses Windows process counters and a CPython child handle.')
    require(args.rounds >= 3, 'Use at least three rounds')
    require(not args.output.exists(), 'Choose a new JSON filename')
    get_counters = ct.WinDLL('kernel32', use_last_error=True).K32GetProcessMemoryInfo
    get_counters.argtypes = [wt.HANDLE, ct.POINTER(ProcessMemoryCounters), wt.DWORD]
    get_counters.restype = wt.BOOL
    programs = {k: getattr(args, k).resolve(strict=True) for k in ('before_o2', 'after') if getattr(args, k)}
    evidence = dict(started_at=datetime.now().astimezone().isoformat(),
                    platform=platform.platform(), python=sys.version,
                    script_sha256=file_hash(Path(__file__)),
                    inputs_sha256=file_hash(Path(__file__).with_name('compare_versions.py')),
                    method=('Median of the per-process PeakWorkingSetSize in bytes from Windows '
                            'K32GetProcessMemoryInfo. New child for each measurement, alternating order. '
                            'Includes executable pages, runtime, parsing, solving and serialization. '
                            'Excludes parent process, HTTP server and browser. Not heap allocation.'),
                    rounds=args.rounds, binary_sha256={k: file_hash(v) for k, v in programs.items()}, cases=[])
    for case, action, graph, start, limit in (
        ('routes', 'search', sample(), -1, 19),
        ('dense_search', 'search', dense(10, 'single'), -1, 10),
        ('mixed_single', 'dag', dense(100, 'mixed'), 73, 100),
        ('mixed_all', 'dag', dense(100, 'mixed'), -1, 100),
        ('mixed_loss', 'dag', dense(100, 'loss'), -1, 100),
    ):
        names, edges = graph
        payload = ('\n'.join(['100', f'{start} {limit} 0', f'{len(names)} {len(edges)}', *names,
                              *[f'{a} {b} {rate}' for a, b, rate in edges]]) + '\n').encode()
        raw = {k: [] for k in programs}
        for trial in range(args.rounds):
            for key in (reversed(programs) if trial % 2 else programs):
                peak, reply = measure(programs[key], action, payload, get_counters)
                check_reply(case, graph, start, limit, reply)
                raw[key].append(peak)
        medians = {k: statistics.median(samples) for k, samples in raw.items()}
        evidence['cases'].append(dict(case=case, action=action, input_sha256=sha256(payload).hexdigest(),
                                      n=len(names), m=len(edges), start=start, K=limit,
                                      raw_bytes=raw, median_bytes=medians))
        print(case, {k: round(m / 2**20, 3) for k, m in medians.items()}, 'MiB', flush=True)

    evidence['finished_at'] = datetime.now().astimezone().isoformat()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as f:
        json.dump(evidence, f, indent=2, ensure_ascii=False)
        f.write('\n')


if __name__ == '__main__':
    main()
