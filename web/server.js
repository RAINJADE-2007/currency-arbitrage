import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createReferenceRates } from './reference-rates.js';
import { createNativeEngine } from './native-engine.js';
import { samples, samplePath } from './samples.js';
import { maxDraftBytes } from './draft.js';

const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('PORT 应为 0 至 65535 的整数。');
    process.exit(1);
}
const project = new URL('../', import.meta.url);
const engineName = process.platform === 'win32' ? 'arbitrage_web.exe' : 'arbitrage_web';
const enginePaths = ['build/', 'build/Release/', 'build/Debug/'].map(folder =>
    fileURLToPath(new URL(folder + engineName, project)),
);
const files = new Map([
    ['/', ['web/index.html', 'text/html; charset=utf-8']],
    ['/style.css', ['web/style.css', 'text/css; charset=utf-8']],
]);
for (const name of ['app', 'draft', 'batch-import', 'graph-view', 'network-layout', 'reference-feed', 'simulations', 'samples', 'workbench', 'results', 'result-image']) {
    files.set(`/${name}.js`, [`web/${name}.js`, 'text/javascript; charset=utf-8']);
}
for (const key of Object.keys(samples)) {
    const path = samplePath(key);
    files.set('/' + path, [path, 'text/plain; charset=utf-8']);
}
const actions = new Set(['parse', 'validate', 'weights', 'analyze', 'dag', 'search']);
const getReferenceRates = createReferenceRates();

function send(response, code, type, body) {
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(code, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    response.end(body);
}

function sendJson(response, code, body) {
    send(response, code, 'application/json; charset=utf-8', JSON.stringify(body));
}

async function readInput(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size <= maxDraftBytes) chunks.push(chunk);
    }
    if (size > maxDraftBytes) return null;
    // 不要静默把损坏的输入替换为 U+FFFD，再传给原生解析器。
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

const invokeEngine = createNativeEngine();

async function handle(request, response) {
    const host = request.headers.host;
    const listeningPort = server.address()?.port;
    const suffix = listeningPort === 80 ? '' : `:${listeningPort}`;
    if (host !== `127.0.0.1${suffix}` && host !== `localhost${suffix}`) {
        return sendJson(response, 403, { status: 'InvalidHost' });
    }
    const origin = `http://${host}`;
    const url = new URL(request.url, origin);
    if (url.origin !== origin || (request.headers.origin && request.headers.origin !== origin)) {
        return sendJson(response, 403, { status: 'InvalidOrigin' });
    }
    if (request.method === 'GET' && url.pathname === '/api/reference-rates') {
        const rates = await getReferenceRates();
        return sendJson(response, rates.status === 'Ok' ? 200 : 503, rates);
    }
    const file = files.get(url.pathname);
    if (request.method === 'GET' && file) {
        const content = await readFile(new URL(file[0], project), 'utf8');
        const runtime = enginePaths.some(existsSync) ? 'native' : 'unbuilt';
        return send(response, 200, file[1], url.pathname === '/'
            ? content.replace('name="arbitrage-runtime" content="static"', `name="arbitrage-runtime" content="${runtime}"`)
            : content);
    }
    const action = url.pathname.slice('/api/'.length);
    if (request.method !== 'POST' || !url.pathname.startsWith('/api/') || !actions.has(action)) {
        return sendJson(response, 404, { status: 'NotFound' });
    }
    const amount = url.searchParams.get('amount') ?? '1';
    const solving = action === 'analyze' || action === 'dag' || action === 'search';
    if (solving && /[\r\n\0]/u.test(amount)) {
        return sendJson(response, 400, { status: 'InvalidInput', stage: 'amount' });
    }
    const engine = enginePaths.find(existsSync);
    if (!engine) return sendJson(response, 503, { status: 'EngineUnavailable' });
    if (Number(request.headers['content-length']) > maxDraftBytes) {
        request.resume();
        return sendJson(response, 413, { status: 'InputTooLarge' });
    }
    let graph;
    try {
        graph = await readInput(request);
    } catch {
        return sendJson(response, 400, { status: 'InvalidInput', stage: 'encoding' });
    }
    if (graph === null) return sendJson(response, 413, { status: 'InputTooLarge' });
    if (response.destroyed) return;
    const input = solving ? `${amount}\n${graph}` : graph;
    const reply = await invokeEngine(engine, action, input, response);
    const status = { EngineTimeout: 504, EngineError: 500, EngineOutputTooLarge: 502, EngineBusy: 503, EngineMismatch: 503 }[reply.status] ?? 200;
    sendJson(response, status, reply);
}

const server = createServer((request, response) => {
    handle(request, response).catch(error => {
        console.error(error.message);
        if (!response.headersSent) sendJson(response, 500, { status: 'EngineError' });
    });
});

let fallback = false;
server.on('error', error => {
    if (error.code === 'EADDRINUSE' && process.env.PORT === undefined && !fallback) {
        fallback = true;
        console.log('默认端口正在使用，改用空闲端口。');
        server.listen(0, '127.0.0.1');
        return;
    }
    console.error('启动失败，请检查 PORT 或端口占用情况。', error.message);
    process.exitCode = 1;
});
server.on('listening', () => {
    const address = `http://127.0.0.1:${server.address().port}`;
    console.log(`套汇工作台 ${address}`);
    if (!enginePaths.some(existsSync)) console.log('尚未构建 C++ 程序。运行 npm run build 后刷新页面即可。');
    if (process.platform === 'win32' && process.argv.includes('--open')) {
        const browser = spawn('explorer.exe', [address], { detached: true, stdio: 'ignore', windowsHide: true });
        browser.once('error', () => console.log('请在浏览器中打开上方地址。'));
        browser.unref();
    }
});
server.listen(port, '127.0.0.1');
