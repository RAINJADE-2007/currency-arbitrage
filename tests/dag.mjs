import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseDraft, serializeSnapshot } from '../web/draft.js';

const exe = './build/arbitrage_web' + (process.platform === 'win32' ? '.exe' : '');
const sample = file => parseDraft(readFileSync('data/' + file + '.txt', 'utf8'));
function solve(graph, start, steps, fee, amount = 100) {
    const input = [amount, [start, steps, fee].join(' '), serializeSnapshot(graph)].join('\n');
    const run = spawnSync(exe, ['dag'], { input, encoding: 'utf8' });
    assert.equal(run.status, 0, run.error?.message || run.stderr);
    return JSON.parse(run.stdout);
}

// 独立枚举小图上的所有限步路径，用原始金额连乘验证 DP 与回溯结果。
function check(graph, start, limit, fee) {
    let best = 100;
    function visit(source, vertex, amount, depth) {
        if (vertex === source) best = Math.max(best, amount);
        if (depth === limit) return;
        for (const edge of graph.edges) {
            if (edge.from === vertex)
                visit(source, edge.to, amount * Number(edge.rate) * (1 - fee / 100), depth + 1);
        }
    }
    const sources = start === -1 ? graph.currencies : [graph.currencies[start]];
    for (const source of sources) visit(source, source, 100, 0);
    const result = solve(graph, start, limit, fee);
    assert.equal(result.status, 'Ok');
    assert.equal(result.hasCandidate, best > 100 * (1 + 1e-10));
    if (!result.hasCandidate) return;
    let vertex = result.steps[0].from;
    const origin = vertex;
    let amount = 100;
    assert(start === -1 || origin === start);
    assert(result.edgeIds.length > 0 && result.edgeIds.length <= limit);
    for (const id of result.edgeIds) {
        const edge = graph.edges[id];
        assert.equal(edge.from, graph.currencies[vertex]);
        vertex = graph.currencies.indexOf(edge.to);
        amount *= Number(edge.rate) * (1 - fee / 100);
    }
    assert.equal(origin, vertex);
    assert(Math.abs(amount - best) < 1e-10 * best);
    assert(Math.abs(Number(result.finalAmount) - best) < 1e-10 * best);
}

const triangle = sample('profitable');
for (const limit of [2, 3, 6]) for (const fee of [0, 1, 3]) check(triangle, 0, limit, fee);
const branching = parseDraft('3 7 A B C A A 1.02 A B 2 B A 0.53 A C 0.8 C B 3 B C 0.2 C A 1.4');
for (const start of [-1, 0, 1, 2])
    for (const steps of [1, 2, 4, 6]) for (const fee of [0, 4]) check(branching, start, steps, fee);
for (const file of ['disconnected', 'break_even', 'near_threshold', 'no_arbitrage', 'network_demo'])
    check(sample(file), -1, 4, 0);
check(sample('disconnected'), 0, 5, 0);
for (const [start, steps, fee, amount] of [[-2,3,0,1], [3,3,0,1], [0,0,0,1],
    [0,101,0,1], [0,3,-1,1], [0,3,100,1], [0,3,0,0]])
    assert.equal(solve(triangle, start, steps, fee, amount).status, 'InvalidInput');
assert.equal(solve(parseDraft('0 0'), -1, 1, 0).status, 'EmptyGraph');
console.log('DAG tests passed: enumeration, recovered paths, fees, limits and invalid inputs.');
