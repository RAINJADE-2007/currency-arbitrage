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

// 用同一次求解返回的结构诊断和零费率对照，避免把“无法回程”误说成“有环但亏损”。
export function noReturnReason(reply, options, simulation) {
    if (options.method !== 'dag' || reply.hasCandidate || reply.minimumSteps === undefined) return '';
    if (!reply.minimumSteps) return '所选起点不存在回程。请检查报价方向和缺失的连接。';
    if (reply.minimumSteps > options.steps)
        return `最短回程需要 ${reply.minimumSteps} 步，当前上限为 ${options.steps} 步。能回到起点不一定盈利。`;
    if (reply.feeBlocked) return '同一起点范围和步数下，零手续费有达标回程，扣费后全部低于或等于收益阈值。';
    if (reply.comparisonFailed) return '存在回程。零手续费对照超出计算范围，无法判断费用影响。';
    if (simulation?.states) return `最短回程为 ${reply.minimumSteps} 步。已计入各环节成本，当前步数内没有达标回程。`;
    return `最短回程为 ${reply.minimumSteps} 步。当前步数内，即使零手续费也没有达标回程。`;
}

// 只解释 C++ 已复核的路径。用边号识别完整重复周期，避免将多圈复利当成单圈收益。
export function routeSummary(route, simulation) {
    const ids = route.edgeIds;
    if (!ids?.length) return '';
    let period = ids.length;
    for (let k = 1; k <= ids.length / 2; ++k) {
        if (ids.length % k === 0 && ids.every((id, i) => id === ids[i % k])) {
            period = k;
            break;
        }
    }
    const laps = ids.length / period;
    const gain = Number(route.profitRate);
    if (laps > 1) {
        const single = Math.expm1(Math.log1p(gain) / laps) * 100;
        const note = Number.isFinite(single) && single > 0 ? `，每圈净收益约 ${Number(single.toPrecision(7))}%` : '';
        return `${period} 步路线重复 ${laps} 圈${note}。总收益按复利计算。`;
    }
    if (simulation?.method === 'covered') return '回程为美元借款折现后的期初等值。最后一条边不代表实际换汇。';
    if (simulation?.method === 'markets') return '两个市场、两种货币。转账倍率已计入两地划转成本。';
    if (simulation?.method === 'latency') return '同一快照内的模拟闭环。报价更新后请重新判断。';
    if (period === 1) return '单币种自环。请核对这条同币种报价。';
    if (period === 2) return '双向直接往返。收益来自两条反向报价扣费后的乘积。';
    if (new Set(route.steps.map(step => step.from)).size < period) return '组合回程含重复币种。检索简单闭环可分开比较各条路线。';
    return period === 3 ? '三角闭环，途中没有重复币种。' : `${period} 种货币组成的简单闭环。`;
}

export function describeParameters(options, simulation) {
    const embedded = simulation?.states;
    if (embedded && options.method === 'analyze') return 'Bellman–Ford 对照 · 全图 · 成本已计入边倍率';
    if (options.method === 'analyze') return 'Bellman–Ford 对照 · 全部起点 · 不限步 · 零手续费';
    const title = options.method === 'dag' ? '分层 DAG' : '简单闭环检索';
    if (embedded) return `${title} · ${options.startName} · 最多 ${options.steps} 步 · 成本已计入`;
    return `${title} · ${options.startName} · 最多 ${options.steps} 步 · 每笔 ${options.fee}%`;
}

// 导出的输入与结果来自同一次请求，避免把之后编辑的表单误写进历史结果。
export function reportText({ options, reply, names, label, source, selected, simulation }) {
    const lines = ['套汇计算记录', label, describeParameters(options, simulation), `初始金额 ${options.amount}`,
        '收益阈值为相对收益 1e-10。不同起点按各自币种计价，利润金额不能直接相加。'];
    if (simulation) {
        lines.push('合成教学模拟 · ' + simulation.note, '对照边 ' + simulation.quote,
            `示范路线 ${simulation.path}（${simulation.reference}），单圈 ${simulation.change}%。`);
    }
    let routes = [];
    if (options.method === 'search') {
        routes = reply.routes;
        lines.push(`邻接边扫描 ${reply.scanned} 次，发现 ${reply.found} 个达标简单闭环，列出 ${routes.length} 条。`,
            reply.truncated ? '达到检索上限，仅代表已搜索部分，不保证全图排名。' : '已检索当前起点和步数范围内的简单闭环。');
        if (reply.numericSkipped) lines.push(`有 ${reply.numericSkipped} 个候选在金额复核时超出数值范围。`);
        if (!routes.length) lines.push(describeSearch(reply)[0]);
        if (selected !== undefined) lines.push(`当前查看第 ${selected + 1} 条。`);
    } else if (reply.hasCandidate) routes = [reply];
    else lines.push(options.method === 'dag' ? '指定条件下未找到达标回程。' + noReturnReason(reply, options, simulation) : '当前容差下未检测到负环。');

    routes.forEach((route, index) => {
        const path = routeNames(route, names);
        const coin = path[0];
        lines.push('', `${index + 1}. ${path.join(' → ')}`,
            routeSummary(route, simulation),
            `回程 ${route.finalAmount} ${coin}，${simulation?.method === 'covered' ? '折现差额' : '利润'} ${route.profit} ${coin}，收益率 ${route.profitPercent}%`);
        route.steps.forEach(({ before, rate, after }, i) => {
            const kind = simulation?.edgeNames[route.edgeIds[i]];
            lines.push(`第 ${i+1} 步  ${kind ? kind + '  ' : ''}${before} ${path[i]} × ${rate} = ${after} ${path[i+1]}`);
        });
    });
    lines.push('', '逐步倍率已计入设定的成本。以下为原始图，可单独复制到 TXT 中重算。', '', source.trimEnd(), '');
    return lines.join('\n');
}
