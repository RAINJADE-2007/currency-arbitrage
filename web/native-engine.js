import { spawn } from 'node:child_process';
import { maxDraftBytes } from './draft.js';

// 本地单人工作台只维护一个按需启动的计算进程。每次只发送一帧，收到一行 JSON 后才发送下一帧。
// 当前请求取消或失败时直接丢弃该进程，旧数据不会被后续请求误用。
export function createNativeEngine({ idleMs = 8000, timeoutMs = 10000, maxPending = 24, launch = spawn } = {}) {
    let worker, executable, active, idleTimer;
    const queue = [];

    function discard() {
        clearTimeout(idleTimer);
        const child = worker;
        worker = undefined;
        if (child) child.kill();
    }

    function finish(job, reply, broken = false) {
        if (job === active) {
            active = undefined;
            if (broken) discard();
        } else {
            const index = queue.indexOf(job);
            if (index < 0) return;
            queue.splice(index, 1);
        }
        clearTimeout(job.timer);
        job.response.off('close', job.cancel);
        job.resolve(reply);
        pump();
    }

    function start(path) {
        const child = launch(path, ['--worker'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        worker = child;
        executable = path;
        const failed = () => {
            if (child !== worker) return;
            if (active) finish(active, { status: 'EngineError' }, true);
            else discard();
        };
        child.once('error', failed);
        child.once('close', failed);
        child.stdin.on('error', failed);
        child.stdout.on('error', failed);
        child.stdout.on('data', chunk => {
            if (child !== worker) return;
            if (!active) return discard();
            active.size += chunk.length;
            if (active.size > maxDraftBytes) return finish(active, { status: 'EngineOutputTooLarge' }, true);
            active.chunks.push(chunk);
            const end = chunk.indexOf(10);
            if (end < 0) return;
            if (end !== chunk.length - 1) return failed();
            let reply;
            try {
                reply = JSON.parse(Buffer.concat(active.chunks).toString('utf8'));
                if (typeof reply?.status !== 'string') return failed();
            } catch {
                return failed();
            }
            if (reply.stage === 'request') return finish(active, { status: 'EngineMismatch' }, true);
            finish(active, reply);
        });
    }

    function pump() {
        if (active) return;
        clearTimeout(idleTimer);
        if (!queue.length) {
            if (worker) idleTimer = setTimeout(discard, idleMs).unref();
            return;
        }
        active = queue.shift();
        const { path, input, action } = active;
        try {
            if (worker && path !== executable) discard();
            if (!worker) start(path);
            const header = `${action} ${Buffer.byteLength(input)}\n`;
            worker.stdin.write(header + input, 'utf8');
        } catch {
            finish(active, { status: 'EngineError' }, true);
        }
    }

    return function run(path, action, input, response) {
        if (response.destroyed) return Promise.resolve({ status: 'Cancelled' });
        if (queue.length >= maxPending) return Promise.resolve({ status: 'EngineBusy' });
        return new Promise(resolve => {
            const job = { path, action, input, response, resolve, size: 0, chunks: [] };
            job.cancel = () => finish(job, { status: 'Cancelled' }, true);
            response.once('close', job.cancel);
            job.timer = setTimeout(() => finish(job, { status: 'EngineTimeout' }, true), timeoutMs);
            queue.push(job);
            pump();
        });
    };
}
