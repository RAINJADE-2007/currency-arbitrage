import { validCurrency, parseDraft, serializeDraft, serializeSnapshot } from './draft.js';
import { createGraphView } from './graph-view.js';
import { createReferenceFeed } from './reference-feed.js';
import { simulations, simulationFor, simulationDetails, createMethodPicker } from './simulations.js';
import { examples, classroom, samples, samplePath } from './samples.js';
import { createRequestSlot, parameters, reportText } from './workbench.js';
import { textElement, renderResult, renderAnalysis, renderRoutes } from './results.js';
import { makeResultImage } from './result-image.js';
import { readBatch, maxDatasets } from './batch-import.js';

const byId = id => document.getElementById(id);
const runtime = document.querySelector('meta[name="arbitrage-runtime"]').content;
const native = runtime === 'native';
const dataRequest = createRequestSlot();
const engineRequest = createRequestSlot();
const view = createGraphView(byId('graph'), byId('graph-empty'), focusCurrency);
const none = { currencies: [], edges: [] };
const pageSize = 12;
const draftKey = 'currency-arbitrage.custom-draft.v1';
const referenceMode = 'reference_rates';
const importedDatasets = new Map();
let nextDatasetId = 1;
const state = {
    graph: none,
    source: '0 0\n',
    sample: 'custom',
    weights: null,
    cycle: [],
    page: 0,
    solution: null,
    onlyCycle: false,
    revision: 0,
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
    EngineBusy: ['计算任务较多', '请稍后重试。'],
    EngineMismatch: ['本地程序版本不匹配', '请在源码目录运行 npm run build 后刷新本页。'],
    EngineTimeout: ['计算超时', '可减少兑换次数或指定起点后重试。'],
    EngineOutputTooLarge: ['计算结果过大', '请缩小步数或指定起点后重试。'],
    InputTooLarge: ['图文本过大', '草稿最多支持 2 MiB。'],
};

const result = byId('run-result');
const routes = byId('route-results');
const diagnostic = byId('diagnostic-result');
const draft = byId('draft');
const sourceSelect = byId('sample');

for (const [group, options] of [['simulation-options', simulations], ['example-options', examples], ['classroom-options', classroom]]) {
    byId(group).append(...Object.entries(options).map(([id, item]) => new Option(item.label, id)));
}
const initialParams = new URLSearchParams(window.location.search);
const linkedSample = initialParams.get('method');
const defaultSample = Object.hasOwn(simulations, linkedSample) ? linkedSample : 'triangle';
function chooseMethod(sample) {
    if (!requireAppliedDraft()) return;
    sourceSelect.value = sample;
    void loadSample(sample);
}
const markMethod = createMethodPicker(byId('method-buttons'), chooseMethod);
const quoteButtons = [byId('quote-base'), byId('quote-control')];
quoteButtons.forEach((button, i) => button.addEventListener('click', () => {
    const current = simulations[state.sample];
    if (current && current.version !== i) chooseMethod(current.method + (i ? '_control' : ''));
}));
sourceSelect.value = defaultSample;

function editorMessage(copy = '', error = false) {
    byId('editor-message').textContent = copy;
    byId('editor-message').dataset.error = String(error);
}

function isDirty() {
    return !byId('draft-dirty').hidden;
}

function requireAppliedDraft() {
    if (!isDirty()) return true;
    editorMessage('请先应用或撤销图文本修改。', true);
    for (const group of byId('editor').querySelectorAll('details')) group.open = true;
    draft.focus();
    return false;
}

function setDraftDirty(dirty) {
    byId('draft-dirty').hidden = !dirty;
    byId('discard-draft').hidden = !dirty;
}

function refreshButtons() {
    const busy = Boolean(engineRequest.kind || dataRequest.kind);
    const noGraph = !state.graph || !state.graph.currencies.length;
    const blocked = !native || busy || isReferenceMode();
    for (const id of ['analyze', 'search-routes', 'validate', 'weights']) {
        byId(id).disabled = blocked || isDirty() || (id === 'validate' ? !state.graph : noGraph);
    }
    byId('parse').disabled = blocked;
    byId('download').disabled = isReferenceMode() ? !state.referenceSnapshot : isDirty() || !state.graph || Boolean(dataRequest.kind);
    byId('export-result').hidden = !state.solution || isDirty() || Boolean(dataRequest.kind);
    byId('export-figure').hidden = byId('export-result').hidden;
    byId('run-form').setAttribute('aria-busy', String(Boolean(engineRequest.kind)));
    byId('imported-datasets').hidden = !importedDatasets.size;
    byId('keep-import').hidden = !importedDatasets.has(state.sample);
    byId('clear-imports').hidden = !importedDatasets.size;
    byId('show-imports').hidden = !importedDatasets.size || !byId('batch-status').hidden;
}

function blankResult() {
    if (isDirty()) renderResult(result, '图文本尚未应用', '请在编辑区应用或撤销修改，再运行检测。', 'warning');
    else if (!native) renderResult(result, '仅可预览', '在源码目录执行 npm run build 和 npm start，再打开本地地址。');
    else if (!state.graph) renderResult(result, '请先修正图文本', '可使用下方数据检查工具，或切换至其他样例。', 'warning');
    else if (!state.graph.currencies.length) renderResult(result, '当前还没有币种', '请在下方添加币种，或选择数据来源。');
    else renderResult(result, '等待检测', '选择起点和本金后运行检测，或检索多条简单闭环。');
}

function selectEdges(ids) {
    state.cycle = ids;
    state.onlyCycle = state.onlyCycle && ids.length > 0;
    if (state.onlyCycle) state.page = 0;
    view.setCycle(ids);
    renderEdges();
}

// 结果、可点击的历史路线、导出内容和图表高亮共用一个生命周期。
// 数据诊断有独立输出，不再通过“最后一次动作”推断结果是否仍然有效。
function invalidateSolution() {
    engineRequest.cancel();
    state.solution = null;
    byId('output-message').hidden = true;
    routes.replaceChildren();
    routes.hidden = true;
    if (state.cycle.length || state.onlyCycle) selectEdges([]);
    if (diagnostic.dataset.pending === 'true') diagnostic.textContent = '';
    diagnostic.dataset.pending = 'false';
    blankResult();
    refreshButtons();
}

function cancelData() {
    if (dataRequest.kind === 'batch') byId('batch-message').textContent = '导入已取消，已有图未被本次导入替换。';
    dataRequest.cancel();
    sourceSelect.value = state.sample;
    refreshButtons();
}

function beginData(kind) {
    const selected = sourceSelect.value;
    // 切换图时立即取消正在运行的检测，避免旧计算在新样例加载期间显示。
    if (engineRequest.kind) {
        engineRequest.cancel();
        if (diagnostic.dataset.pending === 'true') diagnostic.textContent = '';
        diagnostic.dataset.pending = 'false';
        if (!state.solution) blankResult();
    }
    cancelData();
    if (kind === 'sample') sourceSelect.value = selected;
    const ticket = dataRequest.begin(kind);
    refreshButtons();
    return ticket;
}

function rememberCustom(source) {
    state.customSource = source;
    const notice = byId('storage-notice');
    try {
        if (source === null) localStorage.removeItem(draftKey);
        else localStorage.setItem(draftKey, source);
        notice.hidden = true;
    } catch {
        notice.hidden = false;
        notice.textContent = '浏览器未能保存本次草稿，请立即导出数据。刷新可能恢复旧版。';
    }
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
    byId('workspace').classList.toggle('reference', active);
    byId('batch-status').hidden = active || byId('batch-status').hidden;
    byId('download').textContent = active ? '导出参考汇率' : '导出数据';
    byId('download').disabled = active && !state.referenceSnapshot;
    if (active) {
        for (const id of ['reference-date', 'reference-sync']) {
            byId(id).textContent = '—';
            byId(id).removeAttribute('datetime');
        }
    }
}

function applyReferenceSnapshot(snapshot) {
    if (!isReferenceMode()) return;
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
    byId('rename-form').querySelector('button').disabled = names.length === 0;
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
    const spec = simulationFor(state.sample);
    byId('edge-kind').hidden = !spec?.edgeNames;
    byId('rate-heading').textContent = spec?.states ? '倍率' : '汇率';
    const query = byId('edge-search').value.trim().toLowerCase();
    const sort = byId('edge-sort').value;
    const chosen = new Set(state.cycle);
    byId('cycle-only').hidden = !chosen.size;
    byId('cycle-only').setAttribute('aria-pressed', String(state.onlyCycle));
    byId('cycle-only').textContent = state.onlyCycle ? '显示所有报价' : '仅看当前路线';
    const visible = edges.map((edge, index) => ({ edge, index })).filter(({edge, index}) =>
        (!state.onlyCycle || chosen.has(index)) &&
        (edge.from.toLowerCase().includes(query) || edge.to.toLowerCase().includes(query)));
    if (sort) visible.sort((a, b) => a.edge[sort].localeCompare(b.edge[sort], 'zh-CN'));
    const connected = new Set(edges.flatMap(edge => [edge.from, edge.to]));
    const isolated = (state.graph?.currencies.length ?? 0) - connected.size;
    byId('edge-stats').textContent = `匹配 ${visible.length} / ${edges.length} 条 · 孤立币种 ${isolated} 个`;
    const total = Math.max(1, Math.ceil(visible.length / pageSize));
    state.page = Math.min(state.page, total - 1);
    const start = state.page * pageSize;
    const rows = visible.slice(start, start + pageSize).map(({ edge: { from, to, rate }, index }) => {
        const row = document.createElement('tr');
        row.classList.toggle('is-cycle', chosen.has(index));
        row.append(textElement('td', from), textElement('td', to), textElement('td', rate));
        if (spec?.edgeNames) row.append(textElement('td', spec.edgeNames[index] || '换汇'));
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
        cell.colSpan = 3 + Number(Boolean(state.weights)) + Number(!readOnly) + Number(Boolean(spec?.edgeNames));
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
        : spec?.states ? '每条边表示该环节的金额倍率，换汇与其他环节分别标注。'
        : state.onlyCycle ? '仅展示所选路线涉及的兑换边，每个方向显示一次。' : '原始单向报价，不含手续费。';
}

function refreshParameters() {
    const dag = byId('solver').value === 'dag';
    byId('dag-options').hidden = !dag;
    byId('dag-limits').hidden = !dag;
    for (const id of ['dag-start', 'dag-steps', 'dag-fee']) byId(id).disabled = !dag;
    const spec = simulationFor(state.sample);
    const covered = simulations[state.sample]?.method === 'covered';
    byId('dag-steps').max = String(spec?.maxSteps ?? 100);
    byId('dag-steps').placeholder = String(spec?.maxSteps ?? (state.graph?.currencies.length || 1));
    byId('dag-start').disabled = !dag || covered;
    byId('dag-fee').disabled = !dag || Boolean(spec?.states);
    byId('start-label').textContent = spec?.states ? '起始账户' : '起点币种';
    byId('limit-label').textContent = spec?.states ? '最多步数' : '最多兑换次数';
    const steps = byId('dag-steps').value || spec?.maxSteps || state.graph?.currencies.length || 1;
    const fee = byId('dag-fee').value;
    byId('parameter-summary').textContent = dag ? `DAG · ${steps} 步 · ${fee || '—'}%` : 'Bellman–Ford';
    byId('method-note').textContent = dag ? '默认步数等于币种数。每次兑换均扣费，按收益率选择最优回程。'
        : '对照算法在全图中寻找一个负环候选，不应用指定起点、步数和手续费。';
    byId('search-note').textContent = dag ? '检测允许重复绕圈。检索只列简单闭环，最多展示 30 条。'
        : '检索多条路线时会切回分层模式，使用已设置的起点、步数和费用。';
    if (dag && spec?.states) {
        byId('method-note').textContent = covered ? '固定从期初美元出发，最多一期四步。借款成本已通过折现计入。'
            : '两笔转账成本已分别写进边的倍率，不再统一扣费。';
    }
    if (!dag && spec?.states) byId('method-note').textContent = '全图查找一个负环候选，各环节成本已写入图中。';
    if (dag && spec?.states) byId('parameter-summary').textContent = `DAG · ${steps} 步 · 成本已计入`;
    if (dag && spec?.maxSteps) {
        byId('search-note').textContent = covered ? '单期模型。最后一步按美元借款利率折现，结果为期初等值金额。'
            : '每个快照最多模拟三步。切换时点会重新计算，不跨时点拼接报价。';
    }
    for (const choice of byId('sample-cases').children) {
        const preset = samples[state.sample]?.cases?.[Number(choice.dataset.index)];
        if (!preset) continue;
        choice.setAttribute('aria-pressed', String(dag && byId('dag-start').value === preset[1]
            && Number(steps) === preset[2] && fee !== '' && Number(fee) === preset[3] && Number(byId('amount').value) === 100));
    }
}

function applyPreset([, start, steps, fee]) {
    byId('solver').value = 'dag';
    byId('amount').value = '100';
    byId('dag-start').value = start;
    byId('dag-steps').value = String(steps);
    byId('dag-fee').value = String(fee);
    refreshParameters();
    invalidateSolution();
}

function showSample(sample) {
    const spec = samples[sample];
    const method = simulationFor(sample);
    markMethod(sample);
    byId('simulation-bar').hidden = !method;
    byId('method-preview').hidden = !method;
    byId('graph-title').textContent = method ? method.name + '模拟' : '汇率关系网';
    byId('graph').setAttribute('aria-label', (method ? method.name + '模拟。' + method.note : '') +
        '有向汇率关系网。可用聚焦币种选择框查看连接，完整汇率见汇率列表。');
    byId('legend-node-label').textContent = method?.states ? '账户状态' : '币种';
    byId('legend-edge-label').textContent = method?.states ? '资金流向' : '兑换方向';
    if (method) {
        quoteButtons.forEach((button, i) => {
            button.textContent = method.versions[i];
            button.setAttribute('aria-pressed', String(spec.version === i));
        });
        const details = simulationDetails(sample, state.graph);
        byId('quote-change').textContent = details.quote;
        byId('preview-assumptions').textContent = details.reference;
        byId('preview-path').textContent = details.path;
        byId('preview-change').textContent = (details.change > 0 ? '+' : '') + details.change + '%';
        byId('preview-change').dataset.positive = String(details.change > 0);
    }
    const imported = importedDatasets.has(sample);
    byId('sample-note').hidden = !spec && !imported;
    byId('sample-note-title').textContent = imported ? '临时导入' : method ? '模拟说明' : spec?.cases ? '课堂实验' : '示例说明';
    byId('sample-expectation').textContent = spec?.note ?? (imported ? '刷新后临时列表会清空。需要保留时请导出，或保存为草稿。' : '');
    const presets = byId('sample-cases');
    presets.hidden = !spec?.cases;
    presets.replaceChildren();
    if (!spec?.cases) return;
    presets.append(textElement('span', '套用参数 · 本金 100'));
    spec.cases.forEach((preset, index) => {
        const button = textElement('button', preset[0]);
        button.title = `起点 ${preset[1] || '全部币种'}，最多 ${preset[2]} 次，每笔 ${preset[3]}%`;
        button.type = 'button';
        button.dataset.index = String(index);
        button.addEventListener('click', () => {
            applyPreset(preset);
            if (method && native) void runAction('dag');
        });
        presets.append(button);
    });
    applyPreset(spec.cases[spec.preferred ?? 0]);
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
    const previous = state.sample;
    const sameDataset = previous === sample && sample === 'custom';
    const pairedSnapshot = simulationFor(sample) && simulationFor(sample) === simulationFor(previous) && previous !== sample;
    cancelData();
    engineRequest.cancel();
    ++state.revision;
    state.source = source;
    state.graph = graph;
    state.sample = sample;
    // 分享链接可直接打开某一张图。离开模拟或转为草稿时去掉旧链接参数。
    if (runtime !== 'static') {
        const location = new URL(window.location.href);
        if (simulationFor(sample)) location.searchParams.set('method', sample);
        else location.searchParams.delete('method');
        if (sample !== referenceMode) location.searchParams.delete('rates');
        if (location.href !== window.location.href) window.history.replaceState(null, '', location);
    }
    state.weights = null;
    state.cycle = [];
    state.onlyCycle = false;
    state.page = Math.min(page, Math.max(0, Math.ceil((graph?.edges.length ?? 0) / pageSize) - 1));
    state.removal = null;
    state.referenceSnapshot = null;
    if (!isReferenceMode()) referenceFeed.stop();
    showReferenceMode(isReferenceMode());
    byId('source-error').hidden = true;
    byId('undo-removal').hidden = true;
    if (sample === 'custom' && graph) rememberCustom(source);
    sourceSelect.value = sample;
    draft.value = source;
    setDraftDirty(false);
    const method = simulationFor(sample);
    byId('graph-count').textContent = method?.states
        ? `${graph.currencies.length} 个账户状态 · ${graph.edges.length} 个环节` : graph
        ? `${graph.currencies.length} 个币种 · ${graph.edges.length} 条兑换边` : '草稿有格式错误';
    byId('graph-hint').textContent = graph?.edges.length > 500
        ? '稠密图简化背景连线 · 聚焦查看完整连接'
        : window.matchMedia('(pointer: coarse)').matches ? '轻点聚焦 · 横向拖动节点 · 按钮缩放'
        : '点击聚焦 · 拖动调整 · Ctrl + 滚轮缩放';
    byId('rate').value = '';
    if (!sameDataset && sample !== 'custom' && !pairedSnapshot) {
        byId('edge-search').value = '';
        byId('edge-sort').value = '';
        byId('dag-start').value = '';
        if (samples[previous]?.cases) {
            byId('dag-steps').value = '';
            byId('dag-fee').value = '0';
        }
    }
    view.setGraph(graph, previewError, Boolean(pairedSnapshot) || sample === 'custom', method);
    fillCurrencies();
    renderEdges();
    editorMessage();
    diagnostic.textContent = '';
    showSample(sample);
    refreshParameters();
    invalidateSolution();
}

// 所有编辑都通过同一个提交点。快照只记录最后一次成功编辑，失败不影响撤销。
const savedControls = ['solver', 'amount', 'dag-start', 'dag-steps', 'dag-fee',
    'focus-currency', 'edge-search', 'edge-sort'];
function commitEdit(source, renamed) {
    if (state.sample !== 'custom' && state.customSource && state.customSource !== state.source
        && state.customSource !== source && parseDraft(state.customSource).currencies.length
        && !window.confirm('编辑会覆盖已有的本机草稿。可先切到自定义草稿导出备份。继续编辑吗？')) return false;
    const controls = Object.fromEntries(savedControls.map(id => [id, byId(id).value]));
    const undo = { source: state.source, sample: state.sample, customSource: state.customSource, page: state.page, controls };
    changeDraft(source, 'custom', false, state.page);
    const updated = name => renamed && name === renamed.old ? renamed.name : name;
    const start = updated(controls['dag-start']);
    if (state.graph.currencies.includes(start)) byId('dag-start').value = start;
    const focus = updated(controls['focus-currency']);
    if (state.graph.currencies.includes(focus)) focusCurrency(focus);
    if (renamed && controls['edge-search'] === renamed.old) {
        byId('edge-search').value = renamed.name;
        renderEdges();
    }
    refreshParameters();
    state.removal = undo;
    byId('undo-removal').hidden = false;
    return true;
}

function applyRemoval(graph, message) {
    if (!commitEdit(serializeDraft(graph))) return false;
    editorMessage(message);
    return true;
}

function apiError(reply) {
    if (reply.stage === 'amount') return ['本金无效', '请输入 C++ 可表示的正数，或缩小金额的指数。'];
    if (reply.stage === 'encoding') return ['文本编码错误', '请先另存为 UTF-8。'];
    return statusCopy[reply.status] ?? statusCopy.EngineError;
}

async function post(action, body, signal, amount) {
    const query = amount ? `?amount=${encodeURIComponent(amount)}` : '';
    const response = await fetch(`./api/${action}${query}`, {
        method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body, signal,
    });
    const reply = await response.json();
    if (!response.ok && reply.status === 'Ok') throw new Error('服务未能完成计算。');
    return reply;
}

async function validateSource(source, signal) {
    if (!native) return;
    const reply = await post('parse', source, signal);
    if (reply.status !== 'Ok') {
        if (reply.status === 'InvalidInput') throw new Error('C++ 解析失败，请检查汇率是否超出可表示范围。');
        throw new Error(apiError(reply).join('。'));
    }
}

async function applyUserText(source) {
    parseDraft(source);
    const ticket = beginData('edit');
    try {
        await validateSource(source, ticket.signal);
        if (!dataRequest.current(ticket)) return false;
        return commitEdit(source);
    } catch (error) {
        if (!dataRequest.current(ticket)) return false;
        throw error;
    } finally {
        if (dataRequest.finish(ticket)) refreshButtons();
    }
}

async function loadSample(sample) {
    if (importedDatasets.has(sample)) {
        changeDraft(importedDatasets.get(sample).source, sample);
        return;
    }
    if (sample === referenceMode && runtime !== 'static') {
        if (isReferenceMode()) { cancelData(); return; }
        changeDraft('0 0\n', referenceMode);
        view.setGraph(none, '正在获取联网汇率…');
        referenceFeed.start();
        return;
    }
    if (sample === 'custom') {
        changeDraft(state.customSource ?? (!isReferenceMode() && state.graph ? state.source : '0 0\n'));
        return;
    }
    const ticket = beginData('sample');
    const status = byId('source-error');
    status.textContent = '正在载入样例…';
    status.hidden = false;
    try {
        const response = await fetch(new URL(`../${samplePath(sample)}`, import.meta.url), { signal: ticket.signal });
        if (!response.ok) throw new Error('找不到示例文件。');
        const source = await response.text();
        if (!dataRequest.current(ticket)) return;
        const method = simulationFor(sample);
        // 同一实验换报价时保持起点、成本、本金和求解方式，避免一次改变多个实验条件。
        const compare = method && method === simulationFor(state.sample) && sample !== state.sample;
        const fields = ['solver', 'amount', 'dag-start', 'dag-steps', 'dag-fee'];
        const previous = compare && fields.map(id => byId(id).value);
        const rerun = compare && state.solution?.options.method === 'search' ? 'search' : null;
        changeDraft(source, sample, sample === 'invalid_rate');
        if (compare) {
            fields.forEach((id, i) => { byId(id).value = previous[i]; });
            refreshParameters();
        }
        if (method && native && byId('run-form').reportValidity()) void runAction(rerun || byId('solver').value);
    } catch (error) {
        if (dataRequest.current(ticket)) {
            sourceSelect.value = state.sample;
            status.textContent = `样例载入失败，已保留原图。${error.message}`;
            status.hidden = false;
        }
    } finally {
        if (dataRequest.finish(ticket)) refreshButtons();
    }
}

function selectRoute(data, index) {
    if (state.solution !== data || data.revision !== state.revision || isDirty()) return false;
    data.selected = index;
    if (index === undefined) {
        selectEdges([]);
        return true;
    }
    const route = data.reply.routes[index];
    renderAnalysis(result, route, data);
    selectEdges(route.edgeIds);
    return true;
}

async function runAction(action) {
    if (!native || isReferenceMode() || engineRequest.kind || dataRequest.kind) return;
    const solving = ['dag', 'analyze', 'search'].includes(action);
    if (action !== 'parse' && (!requireAppliedDraft() || !state.graph)) return;
    let options;
    if (solving) {
        invalidateSolution();
        try {
            options = parameters(action, state.graph, {
                amount: byId('amount').value, start: byId('dag-start').value,
                steps: byId('dag-steps').value || String(simulationFor(state.sample)?.maxSteps ?? ''), fee: byId('dag-fee').value,
            });
        } catch (error) {
            renderResult(result, '请检查参数', error.message, 'warning');
            return;
        }
        renderResult(result, '正在计算', '使用当前图和参数，请稍候。');
    } else {
        diagnostic.dataset.pending = 'true';
        diagnostic.dataset.error = 'false';
        diagnostic.textContent = '正在检查…';
    }
    const label = sourceSelect.selectedOptions[0]?.textContent ?? '自定义图';
    const ticket = engineRequest.begin(action);
    refreshButtons();
    const warn = (title, message) => {
        if (solving) renderResult(result, title, message, 'warning');
        else {
            diagnostic.dataset.error = 'true';
            diagnostic.textContent = `${title}。${message}`;
        }
    };
    try {
        const body = action === 'parse' ? (isDirty() ? draft.value : state.source)
            : (options && action !== 'analyze' ? `${options.start} ${options.steps} ${options.fee}\n` : '') + serializeSnapshot(state.graph);
        const reply = await post(action, body, ticket.signal, options?.amount);
        if (!engineRequest.current(ticket)) return;
        if (reply.status !== 'Ok') {
            warn(...apiError(reply));
        } else if (solving) {
            const data = { options, reply, names: state.graph.currencies, source: state.source,
                label, simulation: simulationDetails(state.sample, state.graph), revision: state.revision };
            state.solution = data;
            if (action === 'search') {
                renderRoutes(routes, result, data, index => selectRoute(data, index));
            } else {
                renderAnalysis(result, reply, data);
                if (reply.hasCandidate) selectEdges(reply.edgeIds);
            }
        } else if (action === 'weights') {
            state.weights = reply.weights;
            renderEdges();
            diagnostic.textContent = `权重已生成，汇率列表显示 ${reply.weights.length} 条 −ln(汇率)。`;
        } else {
            diagnostic.textContent = action === 'parse' ? 'C++ 校验通过，当前图文本可解析。' : '图结构校验通过。';
        }
    } catch {
        if (engineRequest.current(ticket)) {
            if (solving) state.solution = null;
            warn('无法完成请求', '请确认本地服务和计算程序正在运行。');
        }
    } finally {
        if (engineRequest.finish(ticket)) {
            diagnostic.dataset.pending = 'false';
            refreshButtons();
        }
    }
}

byId('search-routes').addEventListener('click', () => {
    byId('solver').value = 'dag';
    byId('run-form').dispatchEvent(new Event('input'));
    if (byId('run-form').reportValidity()) void runAction('search');
});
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
    const { source, sample, customSource, page, controls } = state.removal;
    if (sample !== 'custom') rememberCustom(customSource);
    changeDraft(source, sample, true, page);
    for (const id of savedControls) byId(id).value = controls[id];
    state.page = page;
    focusCurrency(controls['focus-currency']);
    refreshParameters();
    renderEdges();
    byId('rate').focus();
    editorMessage('已恢复上一次编辑前的图和参数，请重新检测。');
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
byId('run-form').addEventListener('invalid', event => {
    const options = event.target.closest('details');
    if (options) options.open = true;
}, true);
function onParametersChanged() {
    refreshParameters();
    invalidateSolution();
}
byId('run-form').addEventListener('input', onParametersChanged);
byId('run-form').addEventListener('change', onParametersChanged);
byId('cycle-only').addEventListener('click', () => {
    if (!state.cycle.length) return;
    state.onlyCycle = !state.onlyCycle;
    state.page = 0;
    if (state.onlyCycle) byId('edge-search').value = '';
    renderEdges();
});
byId('rate-form').addEventListener('input', () => {
    if (dataRequest.kind === 'edit') cancelData();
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
    if (!validCurrency(name) || state.graph.currencies.includes(name)) {
        editorMessage('请输入未使用且不含空白的新名称。', true);
        return;
    }
    if (!state.graph.currencies.includes(old)) return;
    const rename = value => value === old ? name : value;
    try {
        if (!commitEdit(serializeDraft({ currencies: state.graph.currencies.map(rename),
            edges: state.graph.edges.map(e => ({ ...e, from: rename(e.from), to: rename(e.to) })) }), { old, name })) return;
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
draft.addEventListener('input', () => {
    cancelData();
    byId('source-error').hidden = true;
    setDraftDirty(draft.value !== state.source.replace(/\r\n?/gu, '\n'));
    diagnostic.textContent = '';
    editorMessage();
    invalidateSolution();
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
    cancelData();
    diagnostic.textContent = '';
    invalidateSolution();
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
    if (!validCurrency(name)) {
        editorMessage('币种名称不能为空或包含空白。', true);
        return;
    }
    try {
        if (!commitEdit(serializeDraft({ ...state.graph, currencies: [...state.graph.currencies, name] }))) return;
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
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length || !requireAppliedDraft() || isReferenceMode()) return;
    const ticket = beginData('batch');
    const panel = byId('batch-status');
    const message = byId('batch-message');
    panel.hidden = false;
    message.textContent = `正在校验 ${files.length} 个文件…`;
    try {
        const { entries, failures } = await readBatch(files, validateSource, maxDatasets - importedDatasets.size, ticket.signal);
        if (!dataRequest.current(ticket)) return;
        const ids = [];
        for (const entry of entries) {
            const id = `imported-${nextDatasetId++}`;
            importedDatasets.set(id, entry);
            byId('imported-datasets').append(new Option(`${entry.name}（${nextDatasetId - 1}）`, id));
            ids.push(id);
        }
        dataRequest.finish(ticket);
        if (ids.length) changeDraft(entries[0].source, ids[0]);
        message.replaceChildren(textElement('strong', `导入成功 ${entries.length} 个，失败 ${failures.length} 个。`));
        if (entries.length) message.append(textElement('p', '在“数据来源”切换，文件不会合并。临时列表仅在本页面有效。'));
        else message.append(textElement('p', '未替换当前图。'));
        for (const failure of failures) message.append(textElement('p', `${failure.name}：${failure.error}`, 'warning'));
        if (!native) message.append(textElement('p', '预览模式只检查文本格式，尚未经过原生数值校验。'));
    } catch (error) {
        if (dataRequest.current(ticket)) {
            message.textContent = error.message;
            editorMessage(error.message, true);
        }
    } finally {
        dataRequest.finish(ticket);
        refreshButtons();
    }
});

byId('keep-import').addEventListener('click', () => {
    if (!requireAppliedDraft() || !importedDatasets.has(state.sample)) return;
    if (state.customSource !== null && state.customSource !== state.source
        && !window.confirm('保存后会替换上一次自定义草稿。继续保存吗？')) return;
    changeDraft(state.source);
    byId('batch-message').textContent = byId('storage-notice').hidden
        ? '已保存为自定义草稿，可以刷新后恢复。' : '暂存于内存，请立即导出数据。';
});
byId('clear-imports').addEventListener('click', () => {
    if (!requireAppliedDraft() || !importedDatasets.size) return;
    const keep = importedDatasets.get(state.sample);
    const prompt = keep ? '将移除当前图以外的临时导入记录，保留当前图和已有自定义草稿。继续吗？'
        : '将移除所有临时导入记录，保留当前图和已有自定义草稿。继续吗？';
    if (!window.confirm(prompt)) return;
    cancelData();
    for (const option of Array.from(byId('imported-datasets').children)) {
        if (option.value === state.sample) continue;
        importedDatasets.delete(option.value);
        option.remove();
    }
    if (state.removal?.sample.startsWith('imported-') && !importedDatasets.has(state.removal.sample)) {
        state.removal = null;
        byId('undo-removal').hidden = true;
    }
    byId('batch-message').textContent = keep ? '已保留当前图，其余临时记录已清理。' : '已清理临时导入列表。';
    refreshButtons();
});
byId('close-batch').addEventListener('click', () => {
    byId('batch-status').hidden = true;
    refreshButtons();
});
byId('show-imports').addEventListener('click', () => {
    byId('batch-status').hidden = false;
    refreshButtons();
    byId('batch-status').scrollIntoView({ block: 'nearest' });
});

function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadText(filename, text) {
    downloadBlob(filename, new Blob([text], { type: 'text/plain;charset=utf-8' }));
}
byId('export-figure').addEventListener('click', async () => {
    const data = state.solution;
    if (!data || isDirty()) return;
    const selected = data.selected;
    const status = byId('output-message');
    status.hidden = true;
    try {
        const image = makeResultImage(view.snapshot(), data, state.graph.edges.length);
        const png = await new Promise(resolve => image.toBlob(resolve, 'image/png'));
        if (!png) throw new Error('PNG unavailable');
        if (data !== state.solution || selected !== data.selected || isDirty()) return;
        downloadBlob(`arbitrage-${data.options.method}.png`, png);
    } catch {
        if (data === state.solution) {
            status.hidden = false;
            status.textContent = '图片生成失败，请尝试导出计算记录。';
        }
    }
});
byId('download').addEventListener('click', () => {
    if (isReferenceMode() && !state.referenceSnapshot) return;
    if (requireAppliedDraft()) downloadText(isReferenceMode() ? `reference-rates-${state.referenceSnapshot.date}.txt` : simulationFor(state.sample) ? state.sample + '.txt' : 'exchange-graph.txt', state.source);
});
byId('export-result').addEventListener('click', () => {
    if (!state.solution || state.solution.revision !== state.revision || isDirty()) return;
    downloadText('arbitrage-report.txt', reportText(state.solution));
});

byId('runtime-tag').textContent = native ? '本地 C++ 引擎' : '网页预览';
byId('runtime-tag').dataset.ready = String(native);
byId('reference-option').hidden = runtime === 'static';
byId('reference-option').disabled = runtime === 'static';
if (!native) {
    const notice = byId('runtime-notice');
    notice.hidden = false;
    notice.textContent = runtime === 'unbuilt'
        ? '当前缺少计算引擎。请在项目根目录执行 npm run build，完成后刷新本页。'
        : '静态预览仅支持图编辑。运行本地服务后可使用检测和数值校验。';
}
let savedDraft = null;
try {
    const value = localStorage.getItem(draftKey);
    if (value !== null) {
        const graph = parseDraft(value);
        state.customSource = value;
        if (graph.currencies.length) savedDraft = value;
    }
} catch {
    byId('storage-notice').hidden = false;
    byId('storage-notice').textContent = '没有读取到有效的已保存草稿。当前使用示例图，请导出重要数据。';
}
if (runtime !== 'static' && initialParams.get('rates') === 'online') {
    void loadSample(referenceMode);
} else if (savedDraft !== null && !Object.hasOwn(simulations, linkedSample)) {
    changeDraft(savedDraft);
} else {
    draft.value = state.source;
    view.setGraph(none, '正在载入汇率图…');
    fillCurrencies();
    renderEdges();
    refreshParameters();
    refreshButtons();
    void loadSample(defaultSample);
}
