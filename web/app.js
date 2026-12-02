import { isPositiveDecimal, maxDraftBytes, parseDraft, serializeDraft, serializeSnapshot } from './draft.js';
import { createGraphView } from './graph-view.js';
import { createReferenceFeed } from './reference-feed.js';

const byId = id => document.getElementById(id);
const native = document.querySelector('meta[name="arbitrage-runtime"]').content === 'native';
const view = createGraphView(byId('graph'), byId('graph-empty'), focusCurrency);
const none = { currencies: [], edges: [] };
const pageSize = 12;
const draftKey = 'currency-arbitrage.custom-draft.v1';
const referenceMode = 'reference_rates';
const state = {
    graph: none,
    source: '0 0\n',
    sample: 'custom',
    weights: null,
    cycle: [],
    page: 0,
    sourceRequest: 0,
    activeRequest: null,
    lastAction: null,
    customSource: null,
    removal: null,
    referenceSnapshot: null,
};

const referenceFeed = createReferenceFeed({
    onChecking() {
        byId('reference-refresh').disabled = true;
        if (!state.referenceSnapshot) setReferenceStatus('loading', '正在获取汇率');
    },
    onSnapshot: applyReferenceSnapshot,
    onFailure() {
        byId('reference-refresh').disabled = false;
        if (state.referenceSnapshot) {
            setReferenceStatus('stale', '连接失败 · 显示上次数据');
        } else {
            setReferenceStatus('error', '暂时无法获取汇率');
            view.setGraph(none, '暂时无法获取汇率，可点击检查更新重试。');
        }
    },
});

const examples = {
    network_demo: '19 个币种、43 条单向兑换边的合成样例，用于查看区域内连接和跨区兑换路径。',
    profitable: '从 1 USD 出发，闭环换回 1.064 USD，预期收益 6.4%。',
    no_arbitrage: '闭环乘积为 0.931，预期不会报告盈利套汇。',
    break_even: '闭环乘积为 1，正好盈亏平衡。',
    disconnected: 'AAA、BBB、CCC 分量的闭环乘积为 1.2，预期收益 20%。',
    near_threshold: '1.00000000001 可形成候选，预期未通过最终收益阈值。',
    invalid_rate: '汇率为 0，解析将拒绝此输入。',
};

const statusCopy = {
    InvalidInput: ['输入不合法', '请检查数值、字段和图数据格式。'],
    NotFound: ['币种未找到', '兑换边引用的币种需要先在图中声明。'],
    DuplicateCurrency: ['币种重复', '每个币种名称只可声明一次。'],
    DuplicateRate: ['兑换边重复', '每个方向仅保留一条兑换边。'],
    CapacityExceeded: ['超出容量', '最多支持 100 个币种、10,000 条兑换边。'],
    EmptyGraph: ['当前没有币种', '添加币种或选择示例后再检测。'],
    FileError: ['输入读取失败', '请检查图文本。'],
    InvalidCycle: ['闭环恢复失败', '请检查候选环和前驱边信息。'],
    BelowProfitThreshold: ['本次候选未通过收益阈值', '图中仍可能存在其他达到阈值的闭环。'],
    NumericError: ['金额超出计算范围', '请检查数值范围或尝试调整起始金额。'],
    EngineUnavailable: ['尚未构建 C++ 程序', '按照 README 编译 arbitrage_web 后重试。'],
    EngineError: ['无法运行 C++ 程序', '请检查终端输出和编译环境。'],
    InputTooLarge: ['图文本过大', '草稿最多支持 2 MB。'],
};

function textElement(tag, value) {
    const element = document.createElement(tag);
    element.textContent = value;
    return element;
}

function editorMessage(copy = '', error = false) {
    byId('editor-message').textContent = copy;
    byId('editor-message').dataset.error = String(error);
}

function requireAppliedDraft() {
    if (byId('draft-dirty').hidden) return true;
    editorMessage('请先应用或撤销图文本修改。', true);
    return false;
}

function setDraftDirty(dirty) {
    byId('draft-dirty').hidden = !dirty;
    byId('discard-draft').hidden = !dirty;
}

function runResult(title, copy, tone = 'neutral', details = []) {
    const card = byId('run-result');
    card.dataset.tone = tone;
    card.replaceChildren(textElement('strong', title), textElement('p', copy), ...details);
}

function blankResult() {
    if (native) {
        runResult('等待检测', '选择样例或编辑报价后，点击运行检测。');
    } else {
        runResult('当前为静态预览', '在项目目录运行本地服务即可连接 C++ 模块。');
    }
}

function refreshButtons() {
    for (const id of ['analyze', 'parse', 'validate', 'weights']) {
        byId(id).disabled = !native || state.activeRequest !== null;
    }
}

function rememberCustom(source) {
    state.customSource = source;
    try {
        if (source === null) localStorage.removeItem(draftKey);
        else localStorage.setItem(draftKey, source);
    } catch {
        // Keep the current draft in memory if browser storage is unavailable.
    }
}

function clearParseResult() {
    if (state.lastAction !== 'parse') return;
    state.lastAction = null;
    state.activeRequest = null;
    blankResult();
    refreshButtons();
}

function isReferenceMode() {
    return state.sample === referenceMode;
}

function setReferenceStatus(tone, message) {
    const element = byId('reference-status');
    element.dataset.tone = tone;
    if (element.textContent !== message) element.textContent = message;
}

function showReferenceMode(active) {
    for (const id of ['reference-bar', 'reference-legend']) byId(id).hidden = !active;
    for (const id of ['detection', 'detection-link', 'editor', 'editor-link', 'import-file-button', 'edge-action-head', 'cycle-legend']) {
        byId(id).hidden = active;
    }
    byId('download').textContent = active ? '下载汇率快照' : '下载草稿';
    byId('download').disabled = active && !state.referenceSnapshot;
    if (active) {
        for (const id of ['reference-date', 'reference-sync']) {
            byId(id).textContent = '—';
            byId(id).removeAttribute('datetime');
        }
    }
}

function applyReferenceSnapshot(snapshot) {
    const source = serializeDraft(snapshot.graph);
    const first = state.referenceSnapshot === null;
    if (first || source !== state.source) {
        const graph = parseDraft(source);
        state.graph = graph;
        state.source = source;
        if (first) {
            view.setGraph(graph);
            fillCurrencies();
        } else {
            view.updateRates(graph);
        }
        byId('graph-count').textContent = `${graph.currencies.length} 个币种 · ${graph.edges.length} 条兑换边`;
        renderEdges();
    }
    state.referenceSnapshot = snapshot;
    const date = byId('reference-date');
    date.dateTime = date.textContent = snapshot.date;
    const syncTime = byId('reference-sync');
    syncTime.dateTime = snapshot.fetchedAt;
    syncTime.textContent = new Intl.DateTimeFormat('zh-CN', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai',
    }).format(new Date(snapshot.fetchedAt));
    if (snapshot.stale) setReferenceStatus('stale', '同步失败 · 显示上次数据');
    else setReferenceStatus('ready', '已同步');
    byId('reference-refresh').disabled = false;
    byId('download').disabled = false;
}

function fillCurrencies() {
    const names = state.graph?.currencies ?? [];
    for (const id of ['from', 'to', 'remove-currency', 'rename-from']) {
        const select = byId(id);
        const current = select.value;
        select.replaceChildren(...names.map(name => new Option(name, name)));
        select.disabled = names.length === 0;
        if (names.includes(current)) {
            select.value = current;
        } else if (id === 'to' && names.length > 1) {
            select.selectedIndex = 1;
        }
    }
    const start = byId('dag-start');
    const selected = start.value;
    start.replaceChildren(new Option('全部币种', ''), ...names.map(name => new Option(name, name)));
    if (names.includes(selected)) start.value = selected;
    byId('dag-steps').placeholder = String(names.length || 1);
    const focus = byId('focus-currency');
    focus.replaceChildren(new Option('全部币种', ''), ...names.map(name => new Option(name, name)));
    focus.disabled = names.length === 0;
    focusCurrency('');
    byId('rate-form').querySelector('button').disabled = names.length === 0;
    byId('remove-currency-button').disabled = names.length === 0;
}

function focusCurrency(name) {
    byId('focus-currency').value = name;
    view.focusCurrency(name);
    const summary = byId('focus-summary');
    summary.hidden = !name;
    if (!name || !state.graph) return;
    const outgoing = state.graph.edges.filter(edge => edge.from === name).length;
    const incoming = state.graph.edges.filter(edge => edge.to === name).length;
    summary.textContent = `${name} · 转出 ${outgoing} 条 · 转入 ${incoming} 条`;
}

function renderEdges() {
    const edges = state.graph?.edges ?? [];
    const readOnly = isReferenceMode();
    const query = byId('edge-search').value.trim().toLowerCase();
    const sort = byId('edge-sort').value;
    const visible = edges.map((edge, index) => ({ edge, index })).filter(({edge}) =>
        edge.from.toLowerCase().includes(query) || edge.to.toLowerCase().includes(query));
    if (sort) visible.sort((a, b) => a.edge[sort].localeCompare(b.edge[sort], 'zh-CN'));
    const connected = new Set(edges.flatMap(edge => [edge.from, edge.to]));
    const isolated = (state.graph?.currencies.length ?? 0) - connected.size;
    byId('edge-stats').textContent = `匹配 ${visible.length} / ${edges.length} 条 · 孤立币种 ${isolated} 个`;
    const total = Math.max(1, Math.ceil(visible.length / pageSize));
    state.page = Math.min(state.page, total - 1);
    const start = state.page * pageSize;
    const rows = visible.slice(start, start + pageSize).map(({ edge: { from, to, rate }, index }) => {
        const row = document.createElement('tr');
        row.classList.toggle('is-cycle', state.cycle.includes(index));
        row.append(textElement('td', from), textElement('td', to), textElement('td', rate));
        if (state.weights) row.append(textElement('td', state.weights[index]));
        if (readOnly) return row;
        const actions = document.createElement('td');
        actions.className = 'edge-actions';
        const edit = textElement('button', '修改');
        const remove = textElement('button', '删除');
        edit.setAttribute('aria-label', `修改 ${from} 到 ${to} 的汇率`);
        remove.setAttribute('aria-label', `删除 ${from} 到 ${to} 的兑换边`);
        edit.addEventListener('click', () => {
            if (!requireAppliedDraft()) return;
            byId('from').value = from;
            byId('to').value = to;
            byId('rate').value = rate;
            byId('rate').focus();
            byId('rate').select();
        });
        remove.addEventListener('click', () => {
            if (!requireAppliedDraft()) return;
            const remaining = edges.filter((_, edgeIndex) => edgeIndex !== index);
            applyRemoval({ ...state.graph, edges: remaining }, `已删除 ${from} → ${to}。`);
            byId('edges-title').focus();
        });
        actions.append(edit, remove);
        row.append(actions);
        return row;
    });
    if (rows.length === 0) {
        const row = document.createElement('tr');
        const cell = textElement('td', query ? '没有匹配的兑换边。' : readOnly ? '等待联网汇率。' : '当前草稿没有可显示的兑换边。');
        cell.colSpan = 3 + Number(Boolean(state.weights)) + Number(!readOnly);
        row.append(cell);
        rows.push(row);
    }
    byId('edge-rows').replaceChildren(...rows);
    byId('page-count').textContent = `${state.page + 1} / ${total}`;
    byId('previous').disabled = state.page === 0;
    byId('next').disabled = state.page + 1 >= total;
    byId('weight-head').hidden = !state.weights;
    byId('edges-caption').textContent = readOnly ? '同日参考汇率折算出的单向兑换比率。' : state.weights
        ? '负对数权重来自 C++ 模块 B1。'
        : '从图草稿读取的单向汇率。';
}

function changeDraft(source, sample = 'custom', allowInvalid = false, page = 0) {
    let graph = null;
    let previewError = '';
    try {
        graph = parseDraft(source);
    } catch (error) {
        if (!allowInvalid) throw error;
        previewError = error.message;
    }
    state.sourceRequest += 1;
    state.source = source;
    state.graph = graph;
    state.sample = sample;
    state.weights = null;
    state.cycle = [];
    state.page = Math.min(page, Math.max(0, Math.ceil((graph?.edges.length ?? 0) / pageSize) - 1));
    state.activeRequest = null;
    state.lastAction = null;
    state.removal = null;
    state.referenceSnapshot = null;
    if (!isReferenceMode()) referenceFeed.stop();
    showReferenceMode(isReferenceMode());
    byId('source-error').hidden = true;
    byId('undo-removal').hidden = true;
    if (sample === 'custom' && graph) rememberCustom(source);
    byId('sample').value = sample;
    byId('sample-note').hidden = !examples[sample];
    byId('sample-note-title').textContent = sample === 'network_demo' ? '大网示例' : '示例预期';
    byId('sample-expectation').textContent = examples[sample] ?? '';
    byId('draft').value = source;
    setDraftDirty(false);
    byId('graph-count').textContent = graph
        ? `${graph.currencies.length} 个币种 · ${graph.edges.length} 条兑换边`
        : '草稿有格式错误';
    view.setGraph(graph, previewError);
    fillCurrencies();
    renderEdges();
    editorMessage();
    blankResult();
    refreshButtons();
}

function applyRemoval(graph, message) {
    const undo = { source: state.source, sample: state.sample, customSource: state.customSource, page: state.page };
    changeDraft(serializeDraft(graph), 'custom', false, state.page);
    state.removal = undo;
    byId('undo-removal').hidden = false;
    editorMessage(message);
}

// 浏览器负责结构预览，原生解析器复核 long double 数值范围。
async function applyUserText(source, requestVersion = null) {
    parseDraft(source);
    const version = requestVersion ?? ++state.sourceRequest;
    if (native) {
        const response = await fetch('./api/parse', {
            method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: source,
        });
        if (version !== state.sourceRequest) return false;
        const reply = await response.json();
        if (version !== state.sourceRequest) return false;
        if (reply.status !== 'Ok' && reply.status !== 'EngineUnavailable')
            throw new Error(statusCopy[reply.status]?.[1] ?? '原生解析失败。');
    }
    changeDraft(source);
    return true;
}

async function loadSample(sample) {
    const request = ++state.sourceRequest;
    if (sample === referenceMode && native) {
        if (isReferenceMode()) return;
        changeDraft('0 0\n', referenceMode);
        view.setGraph(none, '正在获取联网汇率…');
        referenceFeed.start();
        return;
    }
    if (sample === 'custom') {
        changeDraft(state.customSource ?? (!isReferenceMode() && state.graph ? state.source : '0 0\n'));
        return;
    }
    try {
        const response = await fetch(new URL(`../data/${sample}.txt`, import.meta.url));
        if (!response.ok) throw new Error('找不到示例文件。');
        const source = await response.text();
        if (request === state.sourceRequest) changeDraft(source, sample, true);
    } catch (error) {
        if (request === state.sourceRequest) {
            byId('sample').value = state.sample;
            const sourceError = byId('source-error');
            sourceError.textContent = error.message;
            sourceError.hidden = false;
        }
    }
}

function displayNumber(text) {
    const value = Number(text);
    if (!Number.isFinite(value) || (value === 0 && !/^0(?:\.0*)?$/.test(text))) return text;
    return Number(value.toPrecision(12)).toString();
}

function showAnalysis(reply, dag, limit, fee) {
    if (!reply.hasCandidate) {
        if (dag) runResult('未找到达标路线', `在所选起点、最多 ${limit} 次兑换、每笔手续费 ${fee}% 的条件下，没有超过收益阈值的回程路线。`);
        else runResult('未检测到负环', '检测结果适用于当前图数据和浮点容差。');
        return;
    }
    const names = state.graph?.currencies ?? [];
    const name = id => names[id] ?? `#${id}`;
    const first = name(reply.steps[0].from);
    const path = [first, ...reply.steps.map(step => name(step.to))].join(' → ');
    const steps = document.createElement('ol');
    for (const { from, to, before, after, rate } of reply.steps) {
        steps.append(textElement('li', `${displayNumber(before)} ${name(from)} × ${displayNumber(rate)} = ${displayNumber(after)} ${name(to)}`));
    }
    const rate = textElement('p', reply.profitPercent
        ? `收益率 ${displayNumber(reply.profitPercent)}%`
        : `相对收益 ${reply.profitRate}`);
    const amount = textElement('p',
        `最终金额 ${displayNumber(reply.finalAmount)} ${first}，利润 ${displayNumber(reply.profit)} ${first}。`);
    const details = [rate, amount, steps];
    if (dag) details.unshift(textElement('p', `从第 0 层到第 ${reply.steps.length} 层 · 最多 ${limit} 步 · 每笔手续费 ${fee}% · 下列汇率已扣费`));
    if (dag) {
        const layers = document.createElement('ol');
        layers.className = 'layer-route';
        [first, ...reply.steps.map(step => name(step.to))].forEach((currency, layer) => {
            const item = document.createElement('li');
            item.append(textElement('small', `第 ${layer} 层`), textElement('span', currency));
            layers.append(item);
        });
        details.splice(1, 0, layers);
    }
    runResult(dag ? '限步内净收益率最高的路线' : '发现已复核的盈利闭环', dag ? `起点 ${first} · 共 ${reply.steps.length} 次兑换` : path, 'success', details);
    state.cycle = reply.edgeIds;
    view.setCycle(state.cycle);
    renderEdges();
}

async function runAction(action) {
    if (!native || isReferenceMode() || state.activeRequest !== null) return;
    if (action !== 'parse' && !byId('draft-dirty').hidden) {
        runResult('请先应用图文本', '草稿编辑器里有尚未应用的修改。', 'warning');
        return;
    }
    if (action !== 'parse' && !state.graph) {
        runResult('请先修正图草稿', '可点击解析 TXT，由 C++ 模块检查原始输入。', 'warning');
        return;
    }
    const dag = action === 'dag';
    const solving = dag || action === 'analyze';
    const limit = byId('dag-steps').value || String(state.graph?.currencies.length || 1);
    const fee = byId('dag-fee').value;
    const start = state.graph?.currencies.indexOf(byId('dag-start').value) ?? -1;
    const amount = byId('amount').value.trim();
    if (solving && !isPositiveDecimal(amount)) {
        runResult('初始金额应为正数', '可输入整数、小数或科学计数法。', 'warning');
        return;
    }
    const request = {};
    state.activeRequest = request;
    state.lastAction = action;
    if (solving) {
        state.cycle = [];
        view.setCycle([]);
        renderEdges();
    }
    refreshButtons();
    runResult('正在调用 C++ 模块', '请稍候。');
    try {
        const query = solving ? `?amount=${encodeURIComponent(amount)}` : '';
        const response = await fetch(`./api/${action}${query}`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            body: action === 'parse'
                ? (byId('draft-dirty').hidden ? state.source : byId('draft').value)
                : (dag ? `${start} ${limit} ${fee}\n` : '') + serializeSnapshot(state.graph),
        });
        const reply = await response.json();
        if (state.activeRequest !== request) return;

        if (reply.status === 'NotImplemented') {
            runResult(`模块 ${reply.stage} 待填写`, 'C++ 程序已接通。填写该模块后重新编译，即可继续联调。', 'warning');
        } else if (reply.status !== 'Ok') {
            const [title, copy] = statusCopy[reply.status] ?? statusCopy.EngineError;
            runResult(title, copy, 'warning');
        } else if (solving) {
            showAnalysis(reply, dag, limit, fee);
        } else if (action === 'weights') {
            state.weights = reply.weights;
            renderEdges();
            runResult('权重已生成', `下方兑换边表显示 ${reply.weights.length} 条 −ln(汇率) 权重。`, 'success');
        } else if (action === 'parse') {
            runResult('C++ 校验通过', '当前图文本已通过解析模块的完整检查。', 'success');
        } else {
            runResult('图结构校验通过', '当前图已通过 C++ 模块 A4 的结构检查。', 'success');
        }
    } catch {
        if (state.activeRequest === request) {
            runResult('无法连接本地服务', '请确认服务正在运行。', 'warning');
        }
    } finally {
        if (state.activeRequest === request) {
            state.activeRequest = null;
            refreshButtons();
        }
    }
}

byId('sample').addEventListener('change', event => {
    if (requireAppliedDraft()) {
        void loadSample(event.target.value);
    } else {
        event.target.value = state.sample;
    }
});
byId('clear-graph').addEventListener('click', () => {
    if (requireAppliedDraft()) applyRemoval(none, '已新建空图。');
});
byId('undo-removal').addEventListener('click', () => {
    if (!requireAppliedDraft() || !state.removal) return;
    const { source, sample, customSource, page } = state.removal;
    if (sample !== 'custom') rememberCustom(customSource);
    changeDraft(source, sample, true, page);
    byId('clear-graph').focus();
    editorMessage('已恢复上一次删除或清空前的图。');
});
byId('zoom-in').addEventListener('click', () => view.zoomBy(1.25));
byId('zoom-out').addEventListener('click', () => view.zoomBy(.8));
byId('zoom-reset').addEventListener('click', view.reset);
byId('focus-currency').addEventListener('change', event => focusCurrency(event.target.value));
byId('reference-refresh').addEventListener('click', () => void referenceFeed.refresh());
byId('run-form').addEventListener('submit', event => {
    event.preventDefault();
    void runAction(byId('solver').value);
});
byId('run-form').addEventListener('input', () => {
    const dag = byId('solver').value === 'dag';
    byId('dag-options').hidden = !dag;
    for (const field of byId('dag-options').querySelectorAll('input, select')) field.disabled = !dag;
    if (!['dag', 'analyze'].includes(state.lastAction)) return;
    state.lastAction = null;
    state.activeRequest = null;
    state.cycle = [];
    view.setCycle([]);
    renderEdges();
    blankResult();
    refreshButtons();
});
for (const action of ['parse', 'validate', 'weights']) {
    byId(action).addEventListener('click', () => void runAction(action));
}
for (const id of ['edge-search', 'edge-sort']) {
    byId(id).addEventListener('input', () => { state.page = 0; renderEdges(); });
}
byId('rename-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!requireAppliedDraft() || !state.graph) return;
    const old = byId('rename-from').value;
    const name = byId('rename-to').value.trim();
    if (!name || /\s/u.test(name) || state.graph.currencies.includes(name)) {
        editorMessage('请输入未使用且不含空白的新名称。', true);
        return;
    }
    if (!state.graph.currencies.includes(old)) return;
    const rename = value => value === old ? name : value;
    try {
        changeDraft(serializeDraft({ currencies: state.graph.currencies.map(rename),
            edges: state.graph.edges.map(e => ({ ...e, from: rename(e.from), to: rename(e.to) })) }));
        byId('rename-to').value = '';
        editorMessage(`已将 ${old} 改名为 ${name}，关联汇率已同步。`);
    } catch (error) { editorMessage(error.message, true); }
});
byId('previous').addEventListener('click', () => {
    state.page -= 1;
    renderEdges();
});
byId('next').addEventListener('click', () => {
    state.page += 1;
    renderEdges();
});
byId('draft').addEventListener('input', event => {
    state.sourceRequest += 1;
    byId('sample').value = state.sample;
    setDraftDirty(event.target.value !== state.source.replace(/\r\n?/gu, '\n'));
    clearParseResult();
});

byId('apply-draft').addEventListener('click', async () => {
    try {
        if (!await applyUserText(byId('draft').value)) return;
        editorMessage('图文本已应用到草稿。');
    } catch (error) {
        editorMessage(error.message, true);
    }
});
byId('discard-draft').addEventListener('click', () => {
    byId('draft').value = state.source;
    setDraftDirty(false);
    clearParseResult();
    editorMessage('已恢复应用前的图文本。');
});
byId('currency-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!requireAppliedDraft()) return;
    const name = byId('currency').value.trim();
    if (!state.graph) {
        editorMessage('请先修正草稿格式，或新建空图。', true);
        return;
    }
    if (!name || /\s/u.test(name)) {
        editorMessage('币种名称不能为空或包含空白。', true);
        return;
    }
    try {
        changeDraft(serializeDraft({ ...state.graph, currencies: [...state.graph.currencies, name] }));
        byId('currency-form').reset();
        editorMessage(`已添加 ${name}。`);
    } catch (error) {
        editorMessage(error.message, true);
    }
});
byId('remove-currency-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!requireAppliedDraft() || !state.graph) return;
    const name = byId('remove-currency').value;
    if (!state.graph.currencies.includes(name)) return;
    const currencies = state.graph.currencies.filter(currency => currency !== name);
    const edges = state.graph.edges.filter(edge => edge.from !== name && edge.to !== name);
    const removedCount = state.graph.edges.length - edges.length;
    applyRemoval({ currencies, edges }, `已删除 ${name} 及其关联的 ${removedCount} 条兑换边。`);
});
byId('rate-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!requireAppliedDraft()) return;
    const from = byId('from').value;
    const to = byId('to').value;
    const rate = byId('rate').value.trim();
    if (!state.graph || !from || !to) return;
    const replacement = { from, to, rate };
    const index = state.graph.edges.findIndex(edge => edge.from === from && edge.to === to);
    const edges = state.graph.edges.slice();
    if (index >= 0) edges[index] = replacement;
    else edges.push(replacement);
    try {
        if (!await applyUserText(serializeDraft({ ...state.graph, edges }))) return;
        byId('rate').value = '';
        editorMessage(`已设置 ${from} → ${to} 的汇率。`);
    } catch (error) {
        editorMessage(error.message, true);
    }
});
byId('import-file-button').addEventListener('click', () => {
    if (requireAppliedDraft()) byId('import-file').click();
});
byId('import-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const request = ++state.sourceRequest;
    try {
        if (file.size > maxDraftBytes) throw new Error('草稿不能超过 2 MB。');
        const source = await file.text();
        if (request === state.sourceRequest) {
            if (!await applyUserText(source, request)) return;
            editorMessage(`已导入 ${file.name} 到草稿。`);
        }
    } catch (error) {
        if (request === state.sourceRequest) editorMessage(error.message, true);
    }
});
byId('download').addEventListener('click', () => {
    if (isReferenceMode() && !state.referenceSnapshot) return;
    if (!byId('draft-dirty').hidden) {
        editorMessage('请先应用图文本，再下载草稿。', true);
        return;
    }
    const blob = new Blob([state.source], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = isReferenceMode() ? `reference-rates-${state.referenceSnapshot.date}.txt` : 'exchange-graph.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
});

byId('runtime-tag').textContent = native ? '本地 C++ 接口' : '网页预览';
byId('reference-option').hidden = !native;
byId('reference-option').disabled = !native;
let savedDraft = null;
try {
    savedDraft = localStorage.getItem(draftKey);
    if (savedDraft !== null) {
        if (parseDraft(savedDraft).currencies.length > 0) {
            changeDraft(savedDraft);
        } else {
            // Keep an intentionally empty draft available without opening a blank network.
            state.customSource = savedDraft;
            savedDraft = null;
        }
    }
} catch {
    savedDraft = null;
}
if (native && new URLSearchParams(window.location.search).get('rates') === 'online') {
    void loadSample(referenceMode);
} else if (savedDraft === null) {
    byId('draft').value = state.source;
    byId('sample-note').hidden = true;
    view.setGraph(none);
    blankResult();
    fillCurrencies();
    refreshButtons();
    renderEdges();
    void loadSample('network_demo');
}
