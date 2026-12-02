import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseDraft, serializeSnapshot } from '../web/draft.js';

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

const reservation = createServer();
await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const child = spawn(process.execPath, [join(root, 'web/server.js')], {
    env: { ...env, PORT: String(port) }, cwd: tmpdir(), windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
});
let diagnostics = '';
child.stderr.on('data', chunk => { diagnostics += chunk; });
try {
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server startup timeout: ${diagnostics}`)), 10000);
        const finish = error => { clearTimeout(timer); error ? reject(error) : resolve(); };
        child.once('error', finish);
        child.once('exit', code => finish(new Error(`Server exited ${code}: ${diagnostics}`)));
        child.stdout.on('data', chunk => { if (String(chunk).includes('http://')) finish(); });
    });
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(base)).status, 200);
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
    console.log('Runtime tests passed: CLI, bridge and HTTP solving without MinGW PATH, from an unrelated working directory.');
} finally {
    child.kill();
}
