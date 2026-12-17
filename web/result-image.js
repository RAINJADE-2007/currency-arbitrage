import { describeParameters, describeSearch, displayNumber, routeNames, routeSummary, noReturnReason } from './workbench.js';

// 图片用于讲解当前结果，数值适量舍入。可复算的原始报价和全精度步骤保留在 TXT 记录中。
export function figureContent({ options, reply, names, selected, simulation }) {
    const search = options.method === 'search';
    const choice = search ? reply.routes[selected] : reply.hasCandidate ? reply : undefined;
    const notes = simulation ? ['教学模拟 · 对照边 ' + simulation.quote] : [];
    const reason = noReturnReason(reply, options, simulation);
    if (reason) notes.push(reason);
    if (search) {
        notes.push(`扫描 ${reply.scanned} 次，发现 ${reply.found} 条，列出 ${reply.routes.length} 条。`);
        if (reply.truncated) notes.push('检索已截断，排名仅覆盖已搜索范围。');
        if (reply.numericSkipped) notes.push(`${reply.numericSkipped} 条候选的金额超出范围。`);
    }
    if (choice) {
        notes.push(routeSummary(choice, simulation));
        const path = routeNames(choice, names);
        const title = search ? `简单闭环 · 第 ${selected + 1} 条`
            : options.method === 'dag' ? '限步最优回程' : '已复核负环候选';
        return {
            heading: `${title}    /    ${choice.steps.length} 步`,
            rows: [{ name: path.join(' → '), value: '+' + displayNumber(choice.profitPercent) + '%' }],
            amounts: `${displayNumber(options.amount)} ${path[0]}    →    ${displayNumber(choice.finalAmount)} ${path[0]}       ${simulation?.method === 'covered' ? '折现差额' : '利润'}  ${displayNumber(choice.profit)} ${path[0]}`,
            notes,
        };
    }
    if (search && reply.routes.length) {
        const routes = reply.routes.slice(0, 5);
        return {
            heading: `简单闭环 · 收益率前 ${routes.length} 条`,
            rows: routes.map(route => ({
                name: routeNames(route, names).join(' → '), value: '+' + displayNumber(route.profitPercent) + '%',
            })),
            notes,
        };
    }
    return {
        heading: search ? describeSearch(reply)[0]
            : options.method === 'dag' ? '所选条件下未找到达标回程' : '当前浮点容差下未检测到负环',
        rows: [], notes,
    };
}

export function makeResultImage(graphImage, data, edgeCount) {
    const { heading, rows, amounts, notes } = figureContent(data);
    const width = 1120;
    const mapHeight = Math.min(570, Math.floor(width * graphImage.height / graphImage.width));
    const contentHeight = 112 + rows.length * 46 + (amounts ? 40 : 0) + notes.length * 36;
    const height = 140 + mapHeight + contentHeight + 55;
    const image = document.createElement('canvas');
    image.width = width * 2;
    image.height = height * 2;
    const ctx = image.getContext('2d');
    ctx.scale(2, 2);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f6f9fc';
    ctx.fillRect(0, 0, width, height);
    function line(value, x, y, max, fontSize, weight, color, alignment = 'left') {
        ctx.fillStyle = color;
        ctx.font = `${weight} ${fontSize}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
        ctx.textAlign = alignment;
        let text = value;
        if (ctx.measureText(text).width > max) {
            const chars = Array.from(value);
            let count = Math.min(75, Math.floor(chars.length / 2));
            do {
                text = chars.slice(0, count).join('') + ' … ' + chars.slice(-count).join('');
            } while (ctx.measureText(text).width > max && --count > 0);
        }
        ctx.fillText(text, x, y, max);
    }
    const ink = '#12283e', muted = '#455e76', teal = '#057364';
    const pad = 42;
    line('B13    /    套汇工作台', pad, 32, 490, 18, 650, teal);
    const unit = data.simulation?.states ? '个账户状态' : '个币种';
    line(`${data.names.length} ${unit}    ·    ${edgeCount} 条有向边`, width - pad, 32, 480, 18, 500, muted, 'right');
    line(data.label, pad, 72, width - pad * 2, 32, 700, ink);
    line(describeParameters(data.options, data.simulation) + '   ·   本金 ' + displayNumber(data.options.amount), pad, 111, width - pad * 2, 20, 500, muted);
    ctx.fillStyle = '#102336';
    ctx.fillRect(0, 140, width, mapHeight);
    const mapWidth = graphImage.width * mapHeight / graphImage.height;
    ctx.drawImage(graphImage, (width - mapWidth) / 2, 140, mapWidth, mapHeight);
    let y = 140 + mapHeight + 47;
    line(heading, pad, y, width - 2 * pad, 24, 650, ink);
    for (const item of rows) {
        y += 46;
        line(item.name, pad, y, width - 2 * pad - 270, 26, 600, ink);
        line(item.value, width - pad, y, 252, 27, 700, teal, 'right');
    }
    if (amounts) line(amounts, pad, y += 41, width - 2 * pad, 22, 500, muted);
    for (const note of notes) line(note, pad, y += 36, width - 2 * pad, 17, 500, muted);
    ctx.fillStyle = '#dae5ee';
    ctx.fillRect(pad, height - 67, width - 2 * pad, 1);
    const density = edgeCount > 500 ? '稠密图已简化背景连线。' : '';
    line(density + '图中标注原始倍率。金额按起点单位计算，完整路径与扣费明细见 TXT 计算记录。', pad, height - 33,
        width - 2 * pad, 17, 500, muted);
    return image;
}
