import { isPositiveDecimal } from './draft.js';

// 同一通道只提交最后一次请求。AbortSignal 用于中止 I/O，令牌还拦截已经到达的旧响应。
export function createRequestSlot() {
    let active;
    function cancel() {
        const prior = active;
        active = undefined;
        prior?.controller.abort();
    }
    return {
        begin(kind) {
            cancel();
            const controller = new AbortController();
            active = { kind, controller, signal: controller.signal };
            return active;
        },
        cancel,
        get kind() { return active?.kind; },
        current(ticket) { return active !== undefined && active === ticket; },
        finish(ticket) {
            if (active !== ticket) return false;
            active = undefined;
            return true;
        },
    };
}

export function parameters(method, graph, fields) {
    const amount = fields.amount.trim();
    if (!isPositiveDecimal(amount)) throw new Error('初始金额应为正数，可使用科学计数法。');
    if (!graph?.currencies.length) throw new Error('请先选择包含币种的图。');
    if (method === 'analyze') return { method, amount };
    const start = fields.start ? graph.currencies.indexOf(fields.start) : -1;
    if (fields.start && start < 0) throw new Error('所选起点不在当前图中。');
    const steps = fields.steps === '' ? graph.currencies.length : Number(fields.steps);
    if (!Number.isInteger(steps) || steps < 1 || steps > 100) throw new Error('最多兑换次数须为 1 到 100 的整数。');
    // 费率与金额保留原始十进制文本，避免向 C++ 传输时被 JS 舍入。
    const fee = fields.fee.trim();
    if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(fee)
        || !(Number(fee) >= 0 && Number(fee) < 100)) throw new Error('每笔手续费须大于等于 0% 且小于 100%。');
    return { method, amount, start, startName: fields.start || '全部币种', steps, fee };
}

export function displayNumber(text) {
    const value = Number(text);
    if (!Number.isFinite(value) || (value === 0 && !/^0(?:\.0*)?$/.test(text))) return text;
    return Number(value.toPrecision(12)).toString();
}

export function describeSearch(reply) {
    if (reply.routes.length) {
        return ['已找到可比较的路线', '选择路线可查看逐步金额和图中高亮。', 'success'];
    }
    if (reply.numericSkipped > 0) {
        return ['检测到盈利候选，金额超出范围', '没有可展示的金额明细。请调整初始金额或检查汇率后重试。', 'warning'];
    }
    if (reply.truncated) {
        return ['已达到检索上限', '已搜索范围内没有达标路线。可缩小步数或指定起点后重试。', 'warning'];
    }
    return ['未找到达标的简单闭环', '所选条件下没有达标的简单盈利闭环。', 'neutral'];
}

export function routeNames(route, names) {
    return [route.steps[0].from, ...route.steps.map(step => step.to)].map(id => names[id]);
}

export function describeParameters(options) {
    if (options.method === 'analyze') return 'Bellman–Ford 对照 · 全部起点 · 不限步 · 零手续费';
    const title = options.method === 'dag' ? '分层 DAG' : '简单闭环检索';
    return `${title} · ${options.startName} · 最多 ${options.steps} 步 · 每笔 ${options.fee}%`;
}

// 导出的输入与结果来自同一次请求，避免把之后编辑的表单误写进历史结果。
export function reportText({ options, reply, names, label, source, selected }) {
    const lines = ['套汇计算记录', label, describeParameters(options), `初始金额 ${options.amount}`,
        '收益阈值为相对收益 1e-10。不同起点按各自币种计价，利润金额不能直接相加。'];
    let routes = [];
    if (options.method === 'search') {
        routes = reply.routes;
        lines.push(`邻接边扫描 ${reply.scanned} 次，发现 ${reply.found} 个达标简单闭环，列出 ${routes.length} 条。`,
            reply.truncated ? '达到检索上限，仅代表已搜索部分，不保证全图排名。' : '已检索当前起点和步数范围内的简单闭环。');
        if (reply.numericSkipped) lines.push(`有 ${reply.numericSkipped} 个候选在金额复核时超出数值范围。`);
        if (!routes.length) lines.push(describeSearch(reply)[0]);
        if (selected !== undefined) lines.push(`当前查看第 ${selected + 1} 条。`);
    } else if (reply.hasCandidate) routes = [reply];
    else lines.push(options.method === 'dag' ? '指定条件下未找到达标回程。' : '当前容差下未检测到负环。');

    routes.forEach((route, index) => {
        const path = routeNames(route, names);
        const coin = path[0];
        lines.push('', `${index + 1}. ${path.join(' → ')}`,
            `回程 ${route.finalAmount} ${coin}，利润 ${route.profit} ${coin}，收益率 ${route.profitPercent}%`);
        route.steps.forEach(({ before, rate, after }, i) => {
            lines.push(`第 ${i+1} 步  ${before} ${path[i]} × ${rate} = ${after} ${path[i+1]}`);
        });
    });
    lines.push('', '逐步汇率已计入当前手续费。以下为原始报价图，可单独复制到 TXT 中重算。', '', source.trimEnd(), '');
    return lines.join('\n');
}
