import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createNativeEngine } from '../web/native-engine.js';
import { maxDraftBytes, parseDraft, serializeSnapshot } from '../web/draft.js';

const exe = fileURLToPath(new URL('../build/arbitrage_web' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
const graph = parseDraft(readFileSync(new URL('../data/network_routes.txt', import.meta.url), 'utf8'));
const records = [
    ['parse', '\ufeff1 1\r\n元\r\n元 元 2\r\n'],
    ['parse', '1 0 X\x1aY'],
    ['dag', '100\n0 1 0\n1 1 元 0 0 2'],
    ['parse', ''],
    ['search', '200\n-1 19 0\n' + serializeSnapshot(graph)],
    ['validate', '1 0 X'],
];
const payload = records.map(([action, body]) => `${action} ${Buffer.byteLength(body)}\n${body}`).join('');
const run = spawnSync(exe, ['--worker'], { input: payload, encoding: 'utf8', timeout: 15000, windowsHide: true });
assert.equal(run.status, 0, run.error?.message ?? run.stderr);
const frames = run.stdout.trimEnd().split(/\r?\n/u);
assert.equal(frames.length, records.length, 'One JSON line per request, including multi-route results');
const replies = frames.map(line => JSON.parse(line));
assert.deepEqual(replies.map(reply => reply.status), ['Ok', 'InvalidInput', 'Ok', 'InvalidInput', 'Ok', 'Ok']);
assert.equal(Number(replies[2].finalAmount), 200);
assert.equal(replies[4].routes.length, 5);
assert.equal(replies[4].routes[3].steps[0].before, '200');
for (const input of ['parse 100\nshort', 'parse 9999999999\n', 'parse 1.2\n0']) {
    assert.notEqual(spawnSync(exe, ['--worker'], { input, windowsHide: true, timeout: 5000 }).status, 0);
}

// 受控的管道替身，用于确定性触发取消、分块、超时和迟到的关闭事件。
const workers = [];
function launch() {
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = data => { child.input = data; };
    child.stdout = new EventEmitter();
    child.send = chunk => child.stdout.emit('data', Buffer.from(chunk));
    child.kill = () => { child.killed = true; };
    workers.push(child);
    return child;
}
const invoke = createNativeEngine({ launch, maxPending: 2 });
const send = (response = new EventEmitter()) => invoke('engine', 'parse', '1 0 元', response);
const abort = new EventEmitter();
const queued = new EventEmitter();
const first = send(abort), second = send(queued), third = send();
assert.equal(workers.length, 1);
assert.equal(workers[0].input, 'parse 7\n1 0 元');
assert.equal((await send()).status, 'EngineBusy');
queued.emit('close');
assert.equal((await second).status, 'Cancelled');
assert.ok(!workers[0].killed);
abort.emit('close');
assert.equal((await first).status, 'Cancelled');
assert.ok(workers[0].killed);
assert.equal(workers.length, 2);
workers[0].emit('close');
workers[0].send('{"status":"Old"}\n');
workers[1].send('{"status":');
workers[1].send('"Ok"}\n');
assert.equal((await third).status, 'Ok');
const fourth = send();
assert.equal(workers.length, 2);
workers[1].send('not JSON\n');
assert.equal((await fourth).status, 'EngineError');
const fifth = send();
workers[2].send(Buffer.alloc(maxDraftBytes + 1));
assert.equal((await fifth).status, 'EngineOutputTooLarge');
const sixth = send();
workers[3].send('{"status":"InvalidInput","stage":"request"}\n');
assert.equal((await sixth).status, 'EngineMismatch');
const seventh = send();
workers[4].emit('close');
assert.equal((await seventh).status, 'EngineError');
const timeout = createNativeEngine({ launch, timeoutMs: 25 });
assert.equal((await timeout('x', 'parse', '', new EventEmitter())).status, 'EngineTimeout');
assert.ok(workers[5].killed);
console.log('Native worker passed: framed UTF-8, isolation, queue, cancellation, timeouts and crash recovery.');
