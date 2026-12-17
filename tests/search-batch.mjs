import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseDraft, serializeSnapshot } from '../web/draft.js';
import { readBatch } from '../web/batch-import.js';

const binary = './build/arbitrage_web' + (process.platform === 'win32' ? '.exe' : '');
function search(graph, start = -1, k = graph.currencies.length, fee = 0) {
    const run = spawnSync(binary, ['search'], { encoding: 'utf8', input: `100\n${start} ${k} ${fee}\n${serializeSnapshot(graph)}` });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
}
function oracle(graph, start, k, fee) {
    const results = [];
    const ids = new Map(graph.currencies.map((name, id) => [name, id]));
    function visit(root, vertex, visited, path, value) {
        graph.edges.forEach((edge, id) => {
            if (ids.get(edge.from) !== vertex) return;
            const to = ids.get(edge.to), next = value * Number(edge.rate) * (1 - fee / 100);
            if (to === root) {
                if (next > 100 * (1 + 1e-10)) results.push({ edges: [...path, id], amount: next });
            } else if (path.length + 1 < k && !visited.includes(to) && (start >= 0 || to > root))
                visit(root, to, [...visited, to], [...path, id], next);
        });
    }
    for (const root of start < 0 ? graph.currencies.map((_, id) => id) : [start]) visit(root, root, [root], [], 100);
    return results;
}
const fixture = parseDraft(readFileSync('data/classroom/04_competing_routes.txt', 'utf8'));
let dense = { currencies: ['A', 'B', 'C', 'D'], edges: [] };
for (const [i, from] of dense.currencies.entries()) for (const [j, to] of dense.currencies.entries())
    if (i !== j) dense.edges.push({ from, to, rate: String(.96 + ((i * 7 + j * 11) % 9) * .02) });
for (const graph of [fixture, dense, parseDraft('2 2 A B A A 1.1 B B 1.2')]) {
    for (const start of [-1, 0, 1]) for (const k of [1, 2, 3, 4, 6]) for (const fee of [0, 3]) {
        const actual = search(graph, start, k, fee), expected = oracle(graph, start, k, fee);
        assert.equal(actual.status, 'Ok'); assert.equal(actual.truncated, false);
        assert.equal(actual.found, expected.length); assert.equal(actual.routes.length, expected.length);
        assert.equal(new Set(actual.routes.map(route => route.edgeIds.join(','))).size, actual.routes.length);
        actual.routes.forEach((route, i) => {
            const match = expected.find(item => item.edges.join(',') === route.edgeIds.join(','));
            assert(match); assert(Math.abs(Number(route.finalAmount) - match.amount) < 1e-8);
            if (i) assert(Number(actual.routes[i - 1].profitRate) >= Number(route.profitRate) - 1e-12);
        });
    }
}
assert.equal(search(fixture, 0, 6).routes.length, 2); // repeated two-lap routes excluded
assert.equal(search(fixture, -2).status, 'InvalidInput');
assert.equal(search(fixture, 0, 0).status, 'InvalidInput');
assert.equal(search(fixture, 0, 3, 100).status, 'InvalidInput');
const big = { currencies: Array.from({ length: 10 }, (_, i) => 'C' + i), edges: [] };
for (const from of big.currencies) for (const to of big.currencies)
    if (from !== to) big.edges.push({ from, to, rate: '1.001' });
const bounded = search(big);
assert.equal(bounded.truncated, true); assert.equal(bounded.scanned, 50000); assert.equal(bounded.routes.length, 30);
assert.equal(search(parseDraft(readFileSync('data/network_demo.txt', 'utf8'))).routes.length, 0);
assert(search(parseDraft(readFileSync('data/network_routes.txt', 'utf8'))).routes.length > 1);

// 旧 DFS 把 50,000 次预算耗在前几个亏损分支，连最后的达标自环也看不到。
const crowded = { currencies: Array.from({length: 12}, (_, i) => 'C' + i), edges: [] };
for (const from of crowded.currencies) for (const to of crowded.currencies)
    if (from !== to) crowded.edges.push({ from, to, rate: '0.999' });
const flat = search(crowded);
assert.equal(flat.truncated, false);
assert.equal(flat.found, 0);
crowded.edges.push({ from: 'C11', to: 'C11', rate: '1.002' });
const late = search(crowded);
assert.equal(late.truncated, false);
assert.equal(late.found, 1);
assert.deepEqual(late.routes[0].edgeIds, [132]);
assert.equal(search(crowded, -1, 12, 0.3).found, 0);
console.log('Dense loss graph with late winner, DFS adjacency scans:', late.scanned);
const multi = parseDraft(readFileSync('data/network_cross.txt', 'utf8'));
const checked = search(multi);
assert.equal(checked.truncated, false);
assert.equal(checked.found, 4);
assert.deepEqual(checked.routes.map(route => route.steps.length).sort(), [3, 3, 5, 6]);
assert.equal(search(multi, -1, 2).found, 0);
assert.equal(search(multi, -1, 19, 0.2).found, 0);

const good = readFileSync('data/profitable.txt', 'utf8');
const file = (name, source, size = source.length) => ({ name, size, text: async () => source });
const input = [file('same.txt', good), file('bad.txt', '1 1 A A A 0'), file('same.txt', good), file('huge.txt', good, 3 * 1024 * 1024)];
let validations = 0;
const batch = await readBatch(input, async () => { ++validations; });
assert.equal(batch.entries.length, 2); assert.equal(batch.failures.length, 2); assert.equal(validations, 2);
assert.equal(batch.entries[0].name, batch.entries[1].name); // caller supplies unique IDs
assert.equal((await readBatch([file('native-bad.txt', good)], async () => { throw Error('native rejection'); })).failures[0].error, 'native rejection');
assert.equal((await readBatch([file('full.txt', good)], undefined, 0)).entries.length, 0);
await assert.rejects(readBatch(Array(21).fill(file('x', good))));
await assert.rejects(readBatch(Array(6).fill(file('x', good, 2 * 1024 * 1024))));
console.log('Search/batch tests passed: independent simple-cycle oracle, fees, scope, ordering, uniqueness, search cap, big sample, mixed files and limits.');
