import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseDraft, serializeSnapshot } from '../web/draft.js';
import { layoutNetwork } from '../web/network-layout.js';
import { methods, simulations, simulationDetails } from '../web/simulations.js';
import { samplePath } from '../web/samples.js';
import { reportText } from '../web/workbench.js';
import { figureContent } from '../web/result-image.js';

const binary = './build/arbitrage_web' + (process.platform === 'win32' ? '.exe' : '');
const jobs = [];
const shapes = new Set();
assert.equal(Object.keys(methods).length, 6);
for (const [name, spec] of Object.entries(methods)) {
    let original;
    shapes.add(JSON.stringify(spec.points));
    for (const id of [name, name + '_control']) {
        const sample = simulations[id];
        const source = readFileSync(samplePath(id), 'utf8');
        const graph = parseDraft(source);
        const simulation = simulationDetails(id, graph);
        assert.equal(spec.points.length, graph.currencies.length);
        assert.equal(spec.edgeNames?.length ?? graph.edges.length, graph.edges.length);
        assert.equal(graph.currencies[0], spec.start);
        // 固定示范路径按报价顺序计算，必须连续且闭合。
        let current = spec.start;
        for (const edge of graph.edges.slice(0, spec.steps)) {
            assert.equal(edge.from, current);
            current = edge.to;
        }
        assert.equal(current, spec.start);
        if (!original) {
            original = graph;
            assert(Math.abs(100 + simulation.change - spec.expected) < 1e-6);
        } else {
            assert.deepEqual(graph.currencies, original.currencies);
            assert.deepEqual(graph.edges.map(e => [e.from,e.to]), original.edges.map(e => [e.from,e.to]));
            assert.deepEqual(graph.edges.flatMap((e,i) => original.edges[i].rate === e.rate ? [] : [i]), [spec.change]);
            assert(simulation.change < 0);
        }
        for (const [width, height] of [[290,285], [700,340], [1200,460]]) {
            const { points, radius } = layoutNetwork(graph, width, height, spec.points);
            assert(radius > 16);
            for (const p of points) assert(p.x >= radius && p.x <= width-radius && p.y >= radius && p.y <= height-radius);
        }
        const snapshot = serializeSnapshot(graph);
        for (const method of ['analyze','dag','search']) {
            const fields = method === 'analyze' ? '' : `-1 ${spec.steps} 0\n`;
            const body = '100\n' + fields + snapshot;
            const options = { method, startName: '全部币种', steps: spec.steps, amount: '100', fee: '0' };
            jobs.push({ frame: `${method} ${Buffer.byteLength(body)}\n${body}`, sample, spec,
                data: { simulation, label: sample.label, source, names: graph.currencies, options } });
        }
    }
}
assert.equal(shapes.size, 6);
const run = spawnSync(binary, ['--worker'], {input: jobs.map(j => j.frame).join(''), encoding:'utf8', windowsHide:true});
assert.equal(run.status, 0, run.stderr);
const replies = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert.equal(replies.length, jobs.length);
jobs.forEach(({sample, spec, data}, i) => {
    const reply = replies[i];
    assert.equal(reply.status, 'Ok', sample.label);
    const route = reply.routes ? reply.routes[0] : reply.hasCandidate ? reply : undefined;
    assert.equal(Boolean(route), sample.version === 0, sample.label);
    if (reply.routes) {
        assert.equal(reply.truncated, false);
        assert.equal(reply.found, sample.version === 0 ? 1 : 0);
        if (route) data.selected = 0;
    }
    if (route) {
        assert.equal(route.steps.length, spec.steps);
        assert(Math.abs(Number(route.finalAmount) - spec.expected) < 1e-8);
    }
    const record = { ...data, reply };
    const text = reportText(record);
    assert(text.includes(data.simulation.quote));
    assert(text.includes(data.simulation.note));
    const notes = figureContent(record).notes.join(' ');
    assert(notes.includes(data.simulation.quote));
    if (data.simulation.states) assert.doesNotMatch(notes + text, /4 种货币|即使零手续费/);
});
console.log('Simulations passed: 6 distinct layouts, 12 snapshots, 36 solver comparisons, TXT and PNG summaries.');
