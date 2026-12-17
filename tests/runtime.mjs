import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { samples, samplePath } from '../web/samples.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseDraft, serializeSnapshot, maxDraftBytes } from '../web/draft.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const suffix = process.platform === 'win32' ? '.exe' : '';
const env = { ...process.env };
if (process.platform === 'win32') {
    // Only Windows system DLLs are available; no compiler directory is inherited.
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    env.PATH = join(process.env.SystemRoot || 'C:/Windows', 'System32');
}
const run = (name, args, input) => spawnSync(join(root, 'build', name + suffix), args,
    { input, encoding: 'utf8', env, cwd: tmpdir(), windowsHide: true });
const cli = run('arbitrage', [], '0\n');
assert.equal(cli.status, 0, cli.error?.message || cli.stderr || `CLI exit ${cli.status}`);
const bridge = run('arbitrage_web', ['parse'], '0 0\n');
assert.equal(bridge.status, 0, bridge.error?.message || bridge.stderr || `Bridge exit ${bridge.status}`);
assert.equal(JSON.parse(bridge.stdout).status, 'Ok');

const invalidPort = spawnSync(process.execPath, [join(root, 'web/server.js')], {
    env: { ...env, PORT: '-1' }, cwd: tmpdir(), windowsHide: true, timeout: 5000,
});
assert.equal(invalidPort.status, 1);
const child = spawn(process.execPath, [join(root, 'web/server.js')], {
    env: { ...env, PORT: '0' }, cwd: tmpdir(), windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
});
let diagnostics = '';
child.stderr.on('data', chunk => { diagnostics += chunk; });
try {
    const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server startup timeout: ${diagnostics}`)), 10000);
        let address = '';
        const finish = (error, url) => { clearTimeout(timer); error ? reject(error) : resolve(url); };
        child.once('error', finish);
        child.once('exit', code => finish(new Error(`Server exited ${code}: ${diagnostics}`)));
        child.stdout.on('data', chunk => {
            address += chunk;
            const match = address.match(/http:\/\/127\.0\.0\.1:[0-9]+(?=\s)/u);
            if (match) finish(null, match[0]);
        });
    });
    const source = readFileSync(join(root, 'data/profitable.txt'), 'utf8');
    async function post(action, body) {
        const response = await fetch(`${base}/api/${action}`, {
            method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body,
        });
        assert.equal(response.status, 200, await response.clone().text());
        return response.json();
    }
    assert.equal((await post('parse', source)).status, 'Ok');
    const result = await post('dag?amount=100', `0 3 0\n${serializeSnapshot(parseDraft(source))}`);
    assert.equal(result.status, 'Ok');
    assert.equal(result.hasCandidate, true);
    assert(Math.abs(Number(result.finalAmount) - 106.4) < 1e-9);
    const routes = await post('search?amount=100', `-1 3 0\n${serializeSnapshot(parseDraft(source))}`);
    assert.equal(routes.status, 'Ok');
    assert.equal(routes.routes.length, 1);
    assert.equal(routes.truncated, false);
    const home = await fetch(base);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /name="arbitrage-runtime" content="native"/);
    assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    for (const file of ['style.css', ...['app', 'graph-view', 'network-layout', 'reference-feed', 'results',
        'workbench', 'result-image', 'draft', 'simulations', 'samples', 'batch-import'].map(name => name + '.js'),
        ...Object.keys(samples).map(samplePath)]) {
        const response = await fetch(`${base}/${file}`);
        assert.equal(response.status, 200, file);
        assert.equal(await response.text(), readFileSync(join(root, file.startsWith('data/') ? '' : 'web', file), 'utf8'), file);
    }
    for (const path of ['server.js', 'native-engine.js', 'data/classroom/README.md', 'api/unknown']) {
        assert.equal((await fetch(`${base}/${path}`)).status, 404);
    }
    const probe = (path, body, headers = {}) => fetch(`${base}/api/${path}`, { method: 'POST', headers, body });
    const foreign = await probe('parse', '0 0', { Origin: 'https://example.invalid' });
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).status, 'InvalidOrigin');
    assert.equal((await probe('parse', 'X'.repeat(maxDraftBytes + 1))).status, 413);
    const stream = Readable.from([Buffer.alloc(maxDraftBytes, 32), Buffer.from('0 0')]);
    const streamed = await fetch(base + '/api/parse', { method: 'POST', body: stream, duplex: 'half' });
    assert.equal(streamed.status, 413);
    assert.equal((await streamed.json()).status, 'InputTooLarge');
    const encoding = await probe('parse', Buffer.from([0xff, 0xfe]));
    assert.equal(encoding.status, 400);
    assert.equal((await encoding.json()).stage, 'encoding');
    const badAmount = await probe('dag?amount=1%0A2', '');
    assert.equal(badAmount.status, 400);
    assert.equal((await badAmount.json()).stage, 'amount');
    for (const amount of ['-1', '0', '1e999999', 'x', 'NaN']) {
        assert.equal((await post('dag?amount=' + amount, '')).stage, 'amount');
    }
    assert.equal((await post('parse', '\uFEFF1 1\r\n元\r\n元 元 2')).status, 'Ok');
    assert.equal((await post('parse', '1 1\nX\nX X 1e999999')).status, 'InvalidInput');
    assert.equal((await post('parse', '1 0 A\x1aB')).status, 'InvalidInput');
    assert.equal((await post('parse', '1 0 X' + ' '.repeat(maxDraftBytes - 5))).status, 'Ok');
    for (const input of ['1+0 X', '1 1 X 0+0 1', '1 1 X 0 0.1', '1 1 X 0 0 1 extra']) {
        assert.equal((await post('validate', input)).status, 'InvalidInput');
    }
    assert.equal((await post('dag', '0 3.5\n1 0 X')).status, 'InvalidInput');
    const concurrent = await Promise.all(Array.from({ length: 16 }, (_, i) =>
        post('dag?amount=' + (i + 1), '0 1 0\n1 1\n元\n0 0 2\n')));
    assert.deepEqual(concurrent.map(x => Number(x.finalAmount)), Array.from({ length: 16 }, (_, i) => 2 * (i + 1)));
    assert.equal((await post('weights', '1 1 A 0 0 1')).weights.length, 1);
    const big = parseDraft(readFileSync(join(root, 'data/network_routes.txt'), 'utf8'));
    assert.equal((await post('search?amount=100', '-1 19 0\n' + serializeSnapshot(big))).routes.length, 5);
    console.log('Runtime passed: CLI, native worker, HTTP resources, stream limits, invalid requests and 16 concurrent jobs without MinGW PATH.');
} finally {
    child.kill();
}
