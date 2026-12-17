import { describeParameters, describeSearch, displayNumber, routeNames, routeSummary, noReturnReason } from './workbench.js';

export function textElement(tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
}

export function renderResult(container, title, copy, tone = 'neutral', details = []) {
    container.dataset.tone = tone;
    container.replaceChildren(textElement('strong', title), textElement('p', copy), ...details);
}

export function renderAnalysis(container, route, { options, names, simulation }) {
    const scope = describeParameters(options, simulation);
    if (!route.hasCandidate) {
        const dag = options.method === 'dag';
        renderResult(container, dag ? '未找到达标路线' : '未检测到负环', dag
            ? noReturnReason(route, options, simulation) || '所选起点、步数和费用下没有超过收益阈值的回程。'
            : '结论适用于当前图数据和浮点容差。', 'neutral', [textElement('p', scope, 'result-scope')]);
        return;
    }
    const path = routeNames(route, names);
    const first = path[0];
    const metrics = document.createElement('div');
    metrics.className = 'metrics';
    for (const [label, raw, unit] of [
        ['收益率', route.profitPercent, '%'], [simulation?.method === 'covered' ? '折现后金额' : '最终金额', route.finalAmount, ' ' + first],
        [simulation?.method === 'covered' ? '折现差额' : '利润', route.profit, ' ' + first],
    ]) {
        const value = textElement('b', displayNumber(raw) + unit);
        value.title = raw + unit;
        const cell = document.createElement('div');
        cell.append(textElement('small', label), value);
        metrics.append(cell);
    }
    const breakdown = document.createElement('details');
    breakdown.className = 'result-breakdown';
    breakdown.append(textElement('summary', '查看逐步兑换与计算详情'));
    // 分层图允许重复绕圈，简单环和对照算法只有兑换顺序，不标为 DAG 最优层。
    if (options.method === 'dag') {
        const layers = document.createElement('ol');
        layers.className = 'layer-route';
        path.forEach((currency, layer) => {
            const item = document.createElement('li');
            item.append(textElement('small', `第 ${layer} 层`), textElement('span', currency));
            layers.append(item);
        });
        breakdown.append(layers);
    }
    const steps = document.createElement('ol');
    steps.className = 'step-list';
    for (const [i, { from, to, before, after, rate }] of route.steps.entries()) {
        const kind = simulation?.edgeNames[route.edgeIds[i]];
        const item = textElement('li', `${kind ? kind + ' · ' : ''}${displayNumber(before)} ${names[from]} × ${displayNumber(rate)} = ${displayNumber(after)} ${names[to]}`);
        item.title = `${before} × ${rate} = ${after}`;
        steps.append(item);
    }
    breakdown.append(textElement('p', '下列倍率已计入设定的成本。展示值经过舍入，导出记录含完整精度。'), steps);
    const title = { dag: '限步最优回程', search: '已选简单闭环', analyze: '已复核负环候选' }[options.method];
    renderResult(container, `${title} · ${route.steps.length} 步`, path.join(' → '), 'success',
        [metrics, textElement('p', routeSummary(route, simulation), 'result-explanation'), textElement('p', scope, 'result-scope'), breakdown]);
}

export function renderRoutes(panel, container, data, onSelect) {
    const { reply, names } = data;
    panel.replaceChildren();
    panel.hidden = false;
    const [title, description, tone] = describeSearch(reply);
    renderResult(container, title, description, tone);
    panel.append(textElement('p', `发现 ${reply.found} 条达标简单闭环，展示 ${reply.routes.length} 条 · 扫描 ${reply.scanned.toLocaleString('zh-CN')} 次`, 'route-tally'));
    if (reply.truncated) {
        panel.append(textElement('p', '已达 50,000 次扫描上限。排名仅覆盖已搜索的部分，不代表全图排名。', 'warning'));
    }
    if (reply.numericSkipped) {
        panel.append(textElement('p', `${reply.numericSkipped} 个候选在金额复核时超出范围。`, 'warning'));
    }
    if (!reply.routes.length) return;
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.placeholder = '输入币种筛选，如 USD';
    filter.setAttribute('aria-label', '筛选套汇路线');
    const counter = textElement('span', '');
    counter.setAttribute('role', 'status');
    const tools = document.createElement('div');
    tools.className = 'route-tools';
    tools.append(filter, counter);
    const list = document.createElement('div');
    list.className = 'route-list';
    const buttons = reply.routes.map((route, index) => {
        const path = routeNames(route, names);
        const button = document.createElement('button');
        button.type = 'button';
        button.append(textElement('span', path.join(' → ')), textElement('b', '+' + displayNumber(route.profitPercent) + '%'),
            textElement('small', `${route.steps.length} 步 · 回到 ${displayNumber(route.finalAmount)} ${path[0]}`));
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => {
            if (!onSelect(index)) return;
            for (const item of list.children) item.setAttribute('aria-pressed', String(item === button));
        });
        list.append(button);
        return { button, path };
    });
    const empty = textElement('p', '没有匹配的路线，请更换币种或清空筛选。', 'field-note');
    const update = () => {
        const query = filter.value.trim().toLocaleLowerCase();
        let count = 0;
        for (const { button, path } of buttons) {
            button.hidden = !path.some(name => name.toLocaleLowerCase().includes(query));
            if (!button.hidden) ++count;
        }
        counter.textContent = `匹配 ${count} / ${buttons.length}`;
        if (data.selected !== undefined && buttons[data.selected].button.hidden) {
            buttons[data.selected].button.setAttribute('aria-pressed', 'false');
            if (onSelect(undefined)) renderResult(container, title, description, tone);
        }
        empty.hidden = count !== 0;
    };
    filter.addEventListener('input', update);
    update();
    panel.append(tools, list, empty, textElement('p', '按收益率排序，已去除同一环的起点旋转。每条利润按其起点币种计价。'));
}
