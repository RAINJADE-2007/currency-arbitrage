import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readBatch } from '../web/batch-import.js';
import { maxDraftBytes, parseDraft, serializeDraft, serializeSnapshot, validCurrency } from '../web/draft.js';
import { figureContent } from '../web/result-image.js';
import { classroom, samples, samplePath } from '../web/samples.js';
import { createRequestSlot, parameters, reportText, displayNumber, describeSearch, noReturnReason, routeSummary } from '../web/workbench.js';

const text = '\uFEFF2 2\r\n元 美元\r\n元 美元 +.15\r\n美元 元 7e0\r\n';
const graph = parseDraft(text);
assert.deepEqual(parseDraft(serializeDraft(graph)), graph);
assert.deepEqual(graph.currencies, ['元', '美元']);
assert.ok(validCurrency('💱'));
for (const value of ['', 'A B', 'A\uFEFFB', 'A\0', 'A\u00A0B', '\uD800', 'A\u3000B'])
    assert.equal(validCurrency(value), false, value);
assert.throws(() => parseDraft('2 2\nA B\nA B 2\nA B 1'), /第 4 行.*重复/);
assert.throws(() => parseDraft('2 1\nA B\nA C 2'), /第 3 行.*终点/);
assert.throws(() => parseDraft('1 1\nA\nA A 0e10'), /第 3 行.*正数/);
assert.throws(() => parseDraft('2 1\nA B\nA B 1e5\ntail'), /第 4 行.*字段/);
assert.throws(() => parseDraft('101 0'), /容量/);
assert.throws(() => parseDraft('汉'.repeat(Math.ceil(maxDraftBytes / 3))), /2 MiB/);
assert.throws(() => samplePath('constructor'), /找不到/);

const raw = { amount: ' 100.0000000000000001 ', start: '美元', fee: '0.3', steps: '' };
const parsed = parameters('dag', graph, raw);
assert.equal(parsed.start, 1);
assert.equal(parsed.steps, 2);
assert.equal(parsed.amount, raw.amount.trim());
assert.deepEqual(parameters('analyze', graph, { ...raw, steps: '333', fee: '100' }),
    { method: 'analyze', amount: raw.amount.trim() });
for (const [name, values] of [
    ['start', ['JPY']], ['amount', ['', '0', '0.000e18', '1 2', '1\n2', '-1', 'Inf']],
    ['steps', ['0', '1.1', '101', '2a']], ['fee', ['', '100', '-1', '1%', '0 0', 'NaN']],
]) for (const value of values) assert.throws(() => parameters('search', graph, { ...raw, [name]: value }));
assert.equal(displayNumber('1e4932'), '1e4932');
assert.equal(displayNumber('1e-999'), '1e-999');
assert.equal(displayNumber('106.40000000000000001'), '106.4');
const slot = createRequestSlot();
const old = slot.begin('search');
const latest = slot.begin('dag');
assert.ok(old.signal.aborted && !slot.current(old));
assert.equal(slot.finish(old), false);
assert.ok(slot.current(latest));
assert.equal(slot.kind, 'dag');
slot.cancel();
assert.ok(latest.signal.aborted && !slot.current(latest));
assert.equal(slot.finish(slot.begin('validate')), true);
assert.equal(slot.kind, undefined);

const bytes = (name, data) => ({ name, size: data.byteLength, arrayBuffer: async () => data });
const files = [bytes('有效.txt', Buffer.from(text)), bytes('坏编码.txt', Buffer.from([0xff, 0xfe]))];
const batch = await readBatch(files);
assert.equal(batch.entries[0].name, '有效.txt');
assert.equal(batch.failures[0].name, '坏编码.txt');
assert.match(batch.failures[0].error, /UTF-8/);
const controller = new AbortController();
let calls = 0;
await assert.rejects(readBatch([files[0], files[0]], async () => {
    ++calls;
    controller.abort();
}, 20, controller.signal), { name: 'AbortError' });
assert.equal(calls, 1);

const empty = { routes: [], found: 0, scanned: 1, truncated: false, numericSkipped: 0 };
assert.match(describeSearch(empty)[0], /未找到/);
assert.match(describeSearch({ ...empty, truncated: true })[0], /上限/);
const numeric = { ...empty, found: 1, numericSkipped: 1, truncated: true };
assert.match(describeSearch(numeric)[0], /金额超出/);
const partial = reportText({ options: { ...parsed, method: 'search' }, reply: numeric,
    label: '边界测试', source: text, names: graph.currencies });
assert.match(partial, /不保证全图排名/);
assert.match(partial, /复核时超出数值范围/);
assert.doesNotMatch(partial, /未找到达标/);
const summary = figureContent({ options: { ...parsed, method: 'search' }, reply: numeric });
assert.match(summary.heading, /金额超出/);
assert.match(summary.notes.join(''), /截断/);
assert.ok(partial.endsWith(text.trimEnd() + '\n'));

const suffix = process.platform === 'win32' ? '.exe' : '';
const exe = fileURLToPath(new URL(`../build/arbitrage_web${suffix}`, import.meta.url));
function invoke(action, input) {
    const run = spawnSync(exe, [action], { input, encoding: 'utf8', windowsHide: true, timeout: 12000 });
    assert.equal(run.status, 0, run.error?.message || run.stderr);
    return JSON.parse(run.stdout);
}
// CLI 和网页共用的 C++ 诊断须传递到结果图片和 TXT，且严格区分无回程与不盈利。
function verifyDiagnosis(input, start, steps, fee, expected) {
    const g = parseDraft(input);
    const options = { method: 'dag', amount: '100', start, steps, fee, startName: g.currencies[start] ?? '全部币种' };
    const reply = invoke('dag', `100\n${start} ${steps} ${fee}\n${serializeSnapshot(g)}`);
    assert.equal(reply.status, 'Ok');
    assert.equal(reply.hasCandidate, false);
    const data = { options, reply, names: g.currencies, label: 'test', source: input };
    assert.match(noReturnReason(reply, options), expected);
    assert.match(figureContent(data).notes.join(''), expected);
    assert.match(reportText(data), expected);
}
verifyDiagnosis('3 2 A B C A B 1 B A 1.2', 2, 100, 0, /不存在回程/);
verifyDiagnosis('2 2 A B A B 0.8 B A 0.7', -1, 2, 0, /零手续费也没有/);
verifyDiagnosis('3 3 A B C A B 1 B C 1 C A 1.05', 1, 2, 0, /需要 3 步/);
verifyDiagnosis('3 3 A B C A B 1 B C 1 C A 1.05', -1, 3, 2, /扣费后/);
verifyDiagnosis('1 1 A A A 0.5', 0, 1, 1, /最短回程为 1 步/);
const repeated = invoke('dag', '100\n0 6 0\n3 3 A B C 0 1 1 1 2 1 2 0 1.064');
assert.match(routeSummary(repeated), /3 步路线重复 2 圈，每圈净收益约 6.4%/);
assert.match(routeSummary({edgeIds:[1,2,3,1,2,4],steps:[0,1,2,0,1,3].map(from=>({from}))}), /组合回程/);
let classroomCount = 0;
for (const [id, spec] of Object.entries(samples)) {
    const source = readFileSync(new URL('../' + samplePath(id), import.meta.url), 'utf8');
    if (id === 'invalid_rate') {
        assert.throws(() => parseDraft(source));
        assert.equal(invoke('parse', source).status, 'InvalidInput');
        continue;
    }
    const value = parseDraft(source);
    assert.equal(invoke('parse', source).status, 'Ok', id);
    for (const [, start, k, fee, expected] of spec.cases ?? []) {
        const options = parameters('dag', value, {
            amount: '100', start, fee: String(fee), steps: String(k),
        });
        const reply = invoke('dag', `100\n${options.start} ${k} ${fee}\n${serializeSnapshot(value)}`);
        assert.equal(reply.status, 'Ok', id);
        assert.equal(reply.hasCandidate, expected !== null, id);
        const report = reportText({ options, reply, source, names: value.currencies, label: spec.label });
        assert.ok(report.endsWith(source.trimEnd() + '\n'));
        const image = figureContent({ options, reply, names: value.currencies });
        assert.equal(image.rows.length, Number(expected !== null));
        if (expected !== null) {
            assert.ok(Math.abs(Number(reply.finalAmount) - expected) < 1e-8, id);
            assert.ok(report.includes(reply.finalAmount));
            assert.ok(report.includes('第 1 步'));
        } else assert.match(report, /未找到达标回程/);
        if (Object.hasOwn(classroom, id)) ++classroomCount;
    }
}
assert.equal(Object.keys(classroom).length, 6);
assert.equal(classroomCount, 11);
console.log(`Workbench passed: ${Object.keys(samples).length} samples, ${classroomCount} classroom settings, UTF-8, cancellation, bounds and report details.`);
