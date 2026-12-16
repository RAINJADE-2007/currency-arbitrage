// node benchmarks/http.mjs <已构建的旧源码根目录> <新 JSON 路径>
// 同一个 Node 可执行文件启动两个独立服务，比较真实本机 HTTP。只请求本地合成数据。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseDraft, serializeSnapshot } from '../web/draft.js';
import { classroom, samplePath } from '../web/samples.js';

if (process.argv.length !== 4) throw Error('Usage: node benchmarks/http.mjs before_dir new_result_file');
const root = fileURLToPath(new URL('../', import.meta.url));
const roots = { before: resolve(process.argv[2]), after: root };
const output = resolve(process.argv[3]);
assert.ok(!existsSync(output), 'Choose a new output path');
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const files = Object.keys(classroom).map(id => readFileSync(join(root, samplePath(id)), 'utf8'));
const large = parseDraft(readFileSync(join(root, samplePath('network_routes')), 'utf8'));
const body = '-1 19 0\n' + serializeSnapshot(large);
const servers = [];
const evidence = {
    started_at: new Date().toISOString(), node: process.version, script_sha256: digest(fileURLToPath(import.meta.url)),
    method: 'One cold search, one discarded warmup, nine alternating HTTP trials. Includes fetch, server, engine and JSON parsing. Excludes browser rendering, disk reads and server startup.',
    data: {},
};
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
async function launch(directory) {
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolveClose => probe.close(resolveClose));
    const endpoint = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, ['web/server.js'], {
        env: { ...process.env, PORT: String(port) }, cwd: directory,
        stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
    });
    servers.push(child);
    await new Promise((resolveStart, reject) => {
        let buffer = '';
        const timer = setTimeout(() => reject(Error('Startup timed out')), 12000);
        child.once('exit', () => { clearTimeout(timer); reject(Error('Server exited early')); });
        child.once('error', err => { clearTimeout(timer); reject(err); });
        child.stdout.on('data', chunk => {
            buffer += chunk;
            if (buffer.includes(endpoint)) { clearTimeout(timer); resolveStart(); }
        });
    });
    return async (action, input) => {
        const response = await fetch(`${endpoint}/api/${action}`, {
            method: 'POST', body: input, signal: AbortSignal.timeout(15000),
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
        assert.equal(response.status, 200);
        const reply = await response.json();
        assert.equal(reply.status, 'Ok');
        return reply;
    };
}

let routes;
async function trial(post, includeBatch) {
    const start = performance.now();
    const reply = await post('search?amount=100', body);
    const search = performance.now() - start;
    assert.equal(reply.truncated, false);
    assert.equal(reply.routes.length, 5);
    routes ??= reply.routes;
    assert.deepEqual(reply.routes, routes);
    if (!includeBatch) return search;
    const next = performance.now();
    for (const source of files) await post('parse', source);
    return { search, batch: performance.now() - next };
}

try {
    const post = {};
    for (const [version, dir] of Object.entries(roots)) {
        const binary = 'arbitrage_web' + (process.platform === 'win32' ? '.exe' : '');
        const engine = join(dir, 'web/native-engine.js');
        post[version] = await launch(dir);
        evidence.data[version] = {
            binary_sha256: digest(join(dir, 'build', binary)), server_sha256: digest(join(dir, 'web/server.js')),
            engine_sha256: existsSync(engine) ? digest(engine) : null,
            cold_search_ms: await trial(post[version], false), search_ms: [], batch_ms: [],
        };
        await trial(post[version], true);
    }
    for (let i = 0; i < 9; ++i) {
        for (const key of (i % 2 ? ['before', 'after'] : ['after', 'before'])) {
            const times = await trial(post[key], true);
            evidence.data[key].search_ms.push(times.search);
            evidence.data[key].batch_ms.push(times.batch);
        }
    }
    for (const [key, data] of Object.entries(evidence.data)) {
        data.median_search_ms = median(data.search_ms);
        data.median_batch_ms = median(data.batch_ms);
        console.log(key, 'first ms', data.cold_search_ms, 'warm ms', data.median_search_ms, 'six-file ms', data.median_batch_ms);
    }
    evidence.finished_at = new Date().toISOString();
    writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
} finally {
    for (const child of servers) child.kill();
}
