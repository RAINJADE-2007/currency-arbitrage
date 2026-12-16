import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'arbitrage-'));
const executable = name => join(root, 'build', name + (process.platform === 'win32' ? '.exe' : ''));
function run(name, input = '') {
    const result = spawnSync(executable(name), [], { input, cwd: temp, windowsHide: true, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
}
try {
    console.log(run('arbitrage_tests').trim());
    const sample = join(root, 'data/classroom/04_competing_routes.txt');
    const saved = '课堂 样例.txt';
    const text = run('arbitrage', `4\n${sample}\n5\n${saved}\n0\n`);
    assert.match(text, /文件保存成功/);
    assert.match(readFileSync(join(temp, saved), 'utf8'), /^4 5/);
    const result = run('arbitrage', `4\n${saved}\n11\nUSD\n6\n0\n100\n12\nUSD\n6\n0\n100\n0\n`);
    assert.match(result, /最终金额：108\.16 USD/);
    assert.match(result, /发现 2 个达标简单闭环/);
    assert.match(result, /最终金额：104 USD/);
    assert.match(result, /最终金额：100\.8 USD/);
    console.log('CLI file round trip, DAG and simple-cycle menu passed.');
} finally {
    rmSync(temp, { recursive: true, force: true });
}
