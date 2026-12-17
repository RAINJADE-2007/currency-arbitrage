// 图数据由 data/methods 下的 TXT 提供。坐标和边注解仅用于展示，不参与求解。
// points 按顶点行，edgeNames 按报价行。每组的对照图只改一条倍率。
export const methods = {
    direct: {
        name: '直接套汇', short: '双向报价', start: 'EUR', steps: 2,
        points: [[.10, .50], [.90, .50]],
        edgeNames: ['甲行', '乙行'], change: 1,
        versions: ['存在价差', '价差收窄'],
        note: '甲行用欧元换英镑，乙行换回欧元。假设两行资金可即时划转，比较往返乘积。',
        expected: 100.38,
    },
    triangle: {
        name: '三角套汇', short: '三币交叉', start: 'USD', steps: 3,
        points: [[.50, 0], [.95, .92], [.05, .92]],
        change: 2, versions: ['交叉偏差', '修正报价'],
        note: '每对货币直接往返都亏损。沿 USD → EUR → GBP → USD 走三步，再对照修正后的回程价。',
        expected: 100.464,
    },
    polygon: {
        name: '多角套汇', short: '五币长环', start: 'USD', steps: 5,
        points: [[.5, 0], [1, .37], [.83, 1], [.17, 1], [0, .37]],
        change: 4, versions: ['长环偏差', '修正报价'],
        note: '从 CNY 直接返回 USD 是三步捷径。再经 HKD、SGD 绕行至第五步，比较两条回程。',
        expected: 100.3104,
    },
    markets: {
        name: '跨市场套汇', short: '两地划转', start: 'USD-A', steps: 4,
        points: [[.09, .05], [.91, .05], [.91, .95], [.09, .95]],
        edgeNames: ['A 换汇', '转欧元', 'B 换汇', '转美元'], change: 1,
        versions: ['低转账费', '高转账费'], states: true,
        note: 'A、B 表示两个市场。横向换汇，纵向转账。欧元转账成本从 0.1% 调至 1%，美元转账成本保持 0.1%。',
        expected: 100.53862074,
    },
    latency: {
        name: '延迟套汇', short: '报价更新', start: 'USD', steps: 3, maxSteps: 3,
        points: [[.02, .5], [.5, 0], [.98, .5], [.5, 1]],
        edgeNames: ['', '日元价', '回程', '', ''], change: 1,
        versions: ['更新前', '更新后'],
        note: '两个时点分别求解，只更新 JPY → EUR。上方日元支路与下方英镑支路共享回程。旧报价可能无法成交。',
        expected: 100.5312,
    },
    covered: {
        name: '抵补利率套汇', short: '一期远期', start: 'USD0', steps: 4, maxSteps: 4, states: true,
        points: [[.08, .1], [.08, .9], [.92, .9], [.92, .1]],
        edgeNames: ['即期', '欧元存款', '远期', '折现'], change: 2,
        versions: ['远期偏差', '调整远期'],
        note: '0 为期初，1 为到期。美元借款一期 4%，欧元存款一期 3%。按锁定远期换回美元，再除以 1.04 比较期初价值。折现仅用于比较。',
        expected: 100.6825,
    },
};

// 同一方法的两个快照共用布局和参数。预期值仅供自动化测试，所有结果均取自原生引擎。
export const simulations = {};
for (const [method, spec] of Object.entries(methods)) {
    spec.versions.forEach((version, index) => {
        const key = method + (index ? '_control' : '');
        const { steps, start } = spec;
        const cases = [
            [`${steps - 1} 步`, start, steps - 1, 0, null],
            [`${steps} 步`, start, steps, 0, index ? null : spec.expected],
        ];
        if (!spec.states) cases.push(['每笔 0.2%', start, steps, 0.2, null]);
        simulations[key] = {
            method, version: index, label: `${spec.name} · ${version}`, note: spec.note, cases, preferred: 1,
        };
    });
}

export function simulationFor(sample) {
    return Object.hasOwn(simulations, sample) ? methods[simulations[sample].method] : undefined;
}

export function simulationDetails(sample, graph) {
    const spec = simulationFor(sample);
    if (!spec) return undefined;
    const edge = graph.edges[spec.change];
    // 前 steps 条边依次组成示范路径。此处只展示固定一圈的乘积，不代替 C++ 的达标判定。
    const path = graph.edges.slice(0, spec.steps);
    const multiplier = path.reduce((value, row) => value * Number(row.rate), 1);
    const reference = `${spec.start} 出发 · ${spec.steps} 步 · 不加额外手续费`;
    const change = Number(((multiplier - 1) * 100).toFixed(6));
    return {
        method: simulations[sample].method, states: Boolean(spec.states),
        edgeNames: spec.edgeNames ?? [], note: spec.note,
        reference, change, path: [spec.start, ...path.map(row => row.to)].join(' → '),
        quote: `${edge.from} → ${edge.to}  × ${edge.rate}`,
    };
}

// 缩略图和主图共享顶点顺序。图标省去方向和金额，具体报价看主图与表格。
function thumbnail(key, spec) {
    const svg = (tag, attrs) => {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
        return node;
    };
    const icon = svg('svg', { viewBox: '0 0 40 34', 'aria-hidden': 'true' });
    const points = spec.points.map(([x, y]) => [4 + x * 32, 4 + y * 26]);
    let path = 'M' + points.join(' L') + ' Z';
    if (key === 'direct') path = 'M7 17 Q20 1 33 17 Q20 33 7 17Z';
    if (key === 'polygon' || key === 'latency') path += ' M' + points[0] + ' L' + points[2];
    if (key === 'covered') path += ' M20 6 V28';
    icon.append(svg('path', { d: path }));
    for (const [cx, cy] of points) icon.append(svg('circle', { cx, cy, r: 2.7 }));
    return icon;
}

export function createMethodPicker(container, choose) {
    for (const [key, spec] of Object.entries(methods)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.method = key;
        button.setAttribute('aria-pressed', 'false');
        const words = document.createElement('span');
        const hint = document.createElement('small');
        words.textContent = spec.name;
        hint.textContent = spec.short;
        words.append(hint);
        button.append(thumbnail(key, spec), words);
        button.addEventListener('click', () => choose(key));
        container.append(button);
    }
    return sample => {
        for (const button of container.children) {
            button.setAttribute('aria-pressed', String(button.dataset.method === simulations[sample]?.method));
        }
    };
}
