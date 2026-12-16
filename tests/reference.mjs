import assert from 'node:assert/strict';
import { createReferenceRates } from '../web/reference-rates.js';
import { createReferenceFeed } from '../web/reference-feed.js';

const data = (date = '2026-12-11') => [
    { base: 'EUR', quote: 'USD', rate: 1.1, date },
    { base: 'EUR', quote: 'GBP', rate: 0.8, date },
    { base: 'EUR', quote: 'JPY', rate: 160, date },
];
const answer = body => ({ ok: true, json: async () => body });
let now = Date.parse('2026-12-16T00:00:00Z'), requests = 0, rows = data();
const rates = createReferenceRates({
    now: () => now, cacheMs: 1000, retryMs: 100,
    request: async (_url, { signal }) => {
        ++requests;
        if (signal.aborted || rows === null) throw new Error('offline');
        return answer(rows);
    },
});
const [a, b] = await Promise.all([rates(), rates()]);
assert.equal(requests, 1);
assert.equal(a, b);
assert.equal(a.status, 'Ok');
assert.equal(a.graph.edges.length, 12);
assert.equal(a.stale, false);
const edge = (from, to) => Number(a.graph.edges.find(e => e.from === from && e.to === to).rate);
assert.ok(Math.abs(edge('USD', 'JPY') - 160 / 1.1) < 1e-11);
assert.ok(Math.abs(edge('USD', 'GBP') * edge('GBP', 'JPY') * edge('JPY', 'USD') - 1) < 1e-12);
now += 999;
assert.equal(await rates(), a);
assert.equal(requests, 1);
now += 1;
rows = null;
const offline = await rates();
assert.equal(offline.stale, true);
assert.equal(offline.graph, a.graph);
assert.equal(offline.fetchedAt, a.fetchedAt);
assert.equal(await rates(), offline);
assert.equal(requests, 2);
for (const broken of [data('2026-11-30'), data('2026-02-30'), [], [data()[0], data()[0], data()[2]],
    [data()[0], data()[1], data('2026-12-12')[2]],
    [{ ...data()[0], rate: 0 }, data()[1], data()[2]],
    [{ ...data()[0], base: 'GBP' }, data()[1], data()[2]]]) {
    now += 100;
    rows = broken;
    assert.deepEqual(await rates(), offline);
}
now += 100;
rows = data('2026-12-14');
const resumed = await rates();
assert.equal(resumed.date, '2026-12-14');
assert.equal(resumed.stale, false);
const cold = createReferenceRates({ request: async () => ({ ok: false, status: 503 }) });
assert.deepEqual(await cold(), { status: 'RatesUnavailable' });

// 切换离开参考模式时，即使上次响应晚到，也不能覆盖当前报价或恢复轮询。
const events = [], pending = [];
const feed = createReferenceFeed({
    onChecking: () => events.push('checking'),
    onFailure: () => events.push('offline'),
    onSnapshot: snapshot => events.push(snapshot.date),
    requestRates: (_url, { signal }) => new Promise(resolve => pending.push({ resolve, signal })),
});
try {
    feed.start();
    await feed.refresh();
    assert.equal(pending.length, 1);
    feed.stop();
    assert.ok(pending[0].signal.aborted);
    feed.start();
    pending[0].resolve(answer(a));
    pending[1].resolve(answer(resumed));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['checking', 'checking', '2026-12-14']);
    const next = feed.refresh();
    pending[2].resolve({ ok: false });
    await next;
    assert.equal(events.at(-1), 'offline');
} finally {
    feed.stop();
}
console.log('Reference tests passed offline: cache, shared requests, cross rates, stale recovery and cancellation.');
