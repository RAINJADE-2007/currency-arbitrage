import { layoutNetwork } from './network-layout.js';

const colors = {
    edge: '#7eacc9',
    outgoing: '#68e6e1',
    incoming: '#b4c4ff',
    profit: '#92efa9',
    rateUp: '#ffb386',
    rateDown: '#91cfff',
    node: '#143a4d',
    border: '#80e3e2',
    label: '#e8f7ff',
};

const rateHighlightMs = 2200;

function pointToward(from, to, distance) {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return {
        x: from.x + (to.x - from.x) * distance / length,
        y: from.y + (to.y - from.y) * distance / length,
    };
}

function drawArrow(context, from, to, length) {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    context.beginPath();
    context.moveTo(to.x, to.y);
    for (const offset of [-.48, .48]) {
        context.lineTo(to.x - length * Math.cos(angle + offset), to.y - length * Math.sin(angle + offset));
    }
    context.closePath();
    context.fill();
}

function drawRate(context, text, x, y, color, normal, occupied, bounds) {
    const label = text.length > 18 ? `${text.slice(0, 15)}…` : text;
    context.font = '600 12px Consolas, monospace';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const half = context.measureText(label).width / 2 + 7;
    // 双向汇率沿各自曲线的外侧排布。标注移动后用短线连回原边，不遮挡币种或已有报价。
    const shift = [0, 14, 28, 42, 56, 70].find(delta => {
        const cx = x + normal.x * delta;
        const cy = y + normal.y * delta;
        return cx - half >= bounds.left && cx + half <= bounds.right && cy - 12 >= bounds.top
            && cy + 12 <= bounds.bottom && !occupied.some(other =>
                Math.abs(other.x - cx) < other.half + half + 3 && Math.abs(other.y - cy) < other.height + 14);
    });
    if (shift === undefined) return;
    context.strokeStyle = color;
    context.lineWidth = 1;
    if (shift) {
        context.beginPath();
        context.moveTo(x, y);
        x += normal.x * shift;
        y += normal.y * shift;
        context.lineTo(x, y);
        context.stroke();
    }
    occupied.push({ x, y, half, height: 11 });
    context.fillStyle = '#0f1a29';
    context.beginPath();
    context.roundRect(x - half, y - 11, half * 2, 22, 6);
    context.fill();
    context.stroke();
    context.fillStyle = '#e5f4ff';
    context.fillText(label, x, y);
}

export function createGraphView(canvas, empty, onFocus = () => {}) {
    const emptyGraph = { currencies: [], edges: [] };
    let graph = emptyGraph;
    let template;
    let links = [];
    let degree = [];
    let background = null;
    let cycle = new Set();
    let rateChanges = new Map();
    let rateTimer = null;
    let focused = '';
    let hovered = -1;
    let placement = null;
    let scale = 1;
    let offsetX = 0;
    let offsetY = 0;
    let pointer = null;
    let pending = false;

    function currentLayout() {
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        if (placement?.width !== width || placement?.height !== height) {
            const { points, radius } = layoutNetwork(graph, width, height, template);
            const radii = points.map((point, index) => {
                const desired = radius * (1 + Math.min(.32, Math.max(0, degree[index] - 3) * .035));
                let limit = Infinity;
                for (const other of points) {
                    if (other === point) continue;
                    limit = Math.min(limit, (Math.hypot(point.x - other.x, point.y - other.y) - 2) / 2);
                }
                return Math.max(0, Math.min(desired, limit));
            });
            placement = { width, height, points, radii };
        }
        return placement;
    }

    function drawLink(context, link, color, emphasis, label, direction = 0) {
        const { points, radii } = placement;
        const { fromIndex, toIndex, paired, rate } = link;
        const from = points[fromIndex];
        const to = points[toIndex];
        const fromRadius = radii[fromIndex];
        const toRadius = radii[toIndex];
        context.strokeStyle = context.fillStyle = color;
        context.lineWidth = direction ? 3.2 : emphasis ? 2.25 : 1.25;
        context.beginPath();
        let labelPoint;
        let normal = { x: 0, y: -1 };
        if (fromIndex === toIndex) {
            const loop = Math.max(11, fromRadius * .73);
            const center = { x: from.x, y: from.y - fromRadius - loop + 3 };
            const endAngle = Math.PI / 2 - .42 + (2 * Math.PI);
            const end = {
                x: center.x + loop * Math.cos(endAngle),
                y: center.y + loop * Math.sin(endAngle),
            };
            context.arc(center.x, center.y, loop, Math.PI / 2 + .42, endAngle);
            context.stroke();
            drawArrow(context, { x: end.x + Math.sin(endAngle), y: end.y - Math.cos(endAngle) }, end, 7.5);
            labelPoint = { x: center.x, y: center.y - loop - 6 };
        } else {
            const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
            normal = { x: (from.y - to.y) / length, y: (to.x - from.x) / length };
            const side = paired ? Math.min(48, length * .19) : 0;
            const control = {
                x: (from.x + to.x) / 2 - (to.y - from.y) * side / length,
                y: (from.y + to.y) / 2 + (to.x - from.x) * side / length,
            };
            const start = pointToward(from, control, Math.min(length * .42, fromRadius + 2));
            const end = pointToward(to, control, Math.min(length * .42, toRadius + 3));
            context.moveTo(start.x, start.y);
            context.quadraticCurveTo(control.x, control.y, end.x, end.y);
            context.stroke();
            drawArrow(context, control, end, Math.min(10, Math.max(5, length * .2)));
            labelPoint = { x: .25 * start.x + .5 * control.x + .25 * end.x,
                y: .25 * start.y + .5 * control.y + .25 * end.y };
        }
        const marker = direction > 0 ? '↑ ' : direction < 0 ? '↓ ' : '';
        return label ? [marker + rate, labelPoint.x, labelPoint.y, color, normal] : null;
    }

    function paint(target, density, hover) {
        const context = target.getContext('2d');
        const { width, height, points, radii } = currentLayout();
        if (!context || width === 0 || height === 0) return;
        // 指针移动时复用像素缓冲区，避免每帧重设宽高引起画布重分配。
        const pixelWidth = Math.round(width * density), pixelHeight = Math.round(height * density);
        if (target.width !== pixelWidth) target.width = pixelWidth;
        if (target.height !== pixelHeight) target.height = pixelHeight;
        context.setTransform(density, 0, 0, density, 0, 0);
        context.clearRect(0, 0, width, height);
        context.translate(width / 2 + offsetX, height / 2 + offsetY);
        context.scale(scale, scale);
        context.translate(-width / 2, -height / 2);

        const relatedNodes = new Set();
        const profitableNodes = new Set();
        const focusedLinks = [];
        const profitableLinks = [];
        const changedLinks = [];
        const baseLabels = [];
        const active = focused || graph.currencies[hover] || '';
        const showBaseRates = !active && (links.length <= 12 || (links.length <= 50 && scale > 1.65));
        links.forEach((link, index) => {
            const followsFocus = link.from === active || link.to === active;
            if (followsFocus) {
                relatedNodes.add(link.fromIndex);
                relatedNodes.add(link.toIndex);
            }
            const direction = rateChanges.get(index);
            if (direction) {
                changedLinks.push({ link, direction });
            } else if (cycle.has(index)) {
                profitableNodes.add(link.fromIndex);
                profitableNodes.add(link.toIndex);
                profitableLinks.push(link);
            } else if (followsFocus) {
                focusedLinks.push(link);
            } else {
                if (background && !background.has(index)) return;
                context.globalAlpha = active || cycle.size ? (template ? .5 : .08) : links.length > 150 ? .16 : links.length > 12 ? .32 : .8;
                const label = drawLink(context, link, link.compared ? '#ffca87' : colors.edge, link.compared, showBaseRates);
                if (label) baseLabels.push(label);
            }
        });
        context.globalAlpha = 1;
        const focusLabels = focusedLinks.map((link, index) =>
            drawLink(context, link, link.from === active ? colors.outgoing : colors.incoming, true, index < 16));
        const profitLabels = profitableLinks.map((link, index) => drawLink(context, link, colors.profit, true, index < 16));
        const changeLabels = changedLinks.map(({ link, direction }) =>
            drawLink(context, link, direction > 0 ? colors.rateUp : colors.rateDown, true, true, direction));
        const left = width / 2 - (width / 2 + offsetX) / scale;
        const top = height / 2 - (height / 2 + offsetY) / scale;
        const bounds = { left, top, right: left + width / scale, bottom: top + height / scale };
        const occupied = points.map((p, i) => ({ ...p, half: radii[i], height: radii[i] }));
        for (const label of [...changeLabels, ...profitLabels, ...focusLabels, ...baseLabels]) {
            if (label) drawRate(context, ...label, occupied, bounds);
        }

        graph.currencies.forEach((name, index) => {
            const { x, y } = points[index];
            const radius = radii[index];
            const selected = name === active;
            const related = relatedNodes.has(index);
            const profitable = profitableNodes.has(index);
            const hub = degree[index] >= 7;
            context.globalAlpha = active && !selected && !related && !profitable ? .34 : 1;
            context.strokeStyle = profitable ? colors.profit : selected || index === hover ? '#ccffff' : colors.border;
            context.fillStyle = selected ? '#236170' : hub ? '#194c65' : colors.node;
            context.lineWidth = selected || profitable ? 2.7 : 1.35;
            if (selected || index === hover) {
                context.shadowColor = '#6ae5df7c';
                context.shadowBlur = selected ? 23 : 12;
            }
            context.beginPath();
            context.arc(x, y, radius, 0, 2 * Math.PI);
            context.fill();
            context.stroke();
            context.shadowBlur = 0;
            if (graph.currencies.length <= 42 || selected || related || profitable || index === hover || scale >= 1.8) {
                const label = [...name];
                const abbreviated = label.length > 5 ? `${label.slice(0, 4).join('')}…` : name;
                context.font = `700 ${Math.min(14, radius * .78)}px system-ui, sans-serif`;
                context.fillStyle = selected ? '#ffffff' : colors.label;
                context.textAlign = 'center';
                context.textBaseline = 'middle';
                context.fillText(abbreviated, x, y + .5, radius * 1.75);
            }
        });
        context.globalAlpha = 1;
    }

    function draw() {
        pending = false;
        paint(canvas, Math.min(window.devicePixelRatio || 1, 2), hovered);
    }

    // 使用相同的节点位置、焦点、缩放和高亮重新绘制，忽略鼠标经过产生的临时高亮。
    function snapshot() {
        const output = document.createElement('canvas');
        paint(output, Math.min(4, Math.max(2, 2300 / Math.max(1, canvas.clientWidth))), -1);
        return output;
    }

    function redraw() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(draw);
    }

    function clearRateChanges() {
        clearTimeout(rateTimer);
        rateTimer = null;
        rateChanges.clear();
    }

    function reset() {
        scale = 1;
        offsetX = 0;
        offsetY = 0;
        placement = null;
        hovered = -1;
        canvas.classList.remove('is-over-node');
        redraw();
    }

    function worldPoint(event) {
        const bounds = canvas.getBoundingClientRect();
        return {
            x: (event.clientX - bounds.left - bounds.width / 2 - offsetX) / scale + bounds.width / 2,
            y: (event.clientY - bounds.top - bounds.height / 2 - offsetY) / scale + bounds.height / 2,
        };
    }

    function hitNode(event) {
        const cursor = worldPoint(event);
        const { points, radii } = currentLayout();
        let closest = -1;
        let distance = Infinity;
        for (const [index, point] of points.entries()) {
            const next = Math.hypot(point.x - cursor.x, point.y - cursor.y);
            if (next < distance && next <= radii[index] + 4 / scale) {
                closest = index;
                distance = next;
            }
        }
        return closest;
    }

    const sizeObserver = new ResizeObserver(redraw);
    sizeObserver.observe(canvas);
    canvas.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || !graph.currencies.length) return;
        pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, node: hitNode(event), moved: false };
        canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
        if (!pointer) {
            const node = hitNode(event);
            if (hovered !== node) {
                hovered = node;
                canvas.classList.toggle('is-over-node', hovered >= 0);
                redraw();
            }
            return;
        }
        if (pointer.id !== event.pointerId) return;
        const dx = event.clientX - pointer.x;
        const dy = event.clientY - pointer.y;
        if (!pointer.moved && Math.hypot(dx, dy) < 5) return;
        const point = currentLayout().points[pointer.node];
        if (point) {
            point.x += dx / scale;
            point.y += dy / scale;
        } else {
            offsetX += dx;
            offsetY += dy;
        }
        Object.assign(pointer, { x: event.clientX, y: event.clientY, moved: true });
        canvas.classList.add('is-dragging');
        redraw();
    });
    for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        canvas.addEventListener(eventName, event => {
            if (pointer?.id !== event.pointerId) return;
            const clicked = !pointer.moved && eventName === 'pointerup';
            const name = graph.currencies[pointer.node] ?? '';
            pointer = null;
            canvas.classList.remove('is-dragging');
            if (clicked) onFocus(name === focused ? '' : name);
        });
    }
    canvas.addEventListener('pointerleave', () => {
        hovered = -1;
        canvas.classList.remove('is-over-node');
        redraw();
    });
    canvas.addEventListener('wheel', event => {
        if (!(event.ctrlKey || event.metaKey) || !graph.currencies.length) return;
        event.preventDefault();
        const anchor = worldPoint(event);
        const { width, height } = currentLayout();
        const previous = scale;
        scale = Math.min(4, Math.max(.45, scale * Math.exp(-event.deltaY * .002)));
        offsetX += (anchor.x - width / 2) * (previous - scale);
        offsetY += (anchor.y - height / 2) * (previous - scale);
        redraw();
    }, { passive: false });

    function setGraph(next, error, preserveLayout = false, simulation) {
        template = simulation?.points;
        const keep = preserveLayout && next && graph.currencies.length === next.currencies.length
            && graph.currencies.every((name, index) => name === next.currencies[index]);
        graph = next ?? emptyGraph;
        clearRateChanges();
        cycle = new Set();
        focused = '';
        pointer = null;
        canvas.classList.remove('is-dragging');
        const indices = new Map(graph.currencies.map((name, index) => [name, index]));
        const pairs = new Set(graph.edges.map(edge => `${edge.from} ${edge.to}`));
        degree = graph.currencies.map(() => 0);
        links = graph.edges.map((edge, index) => {
            const fromIndex = indices.get(edge.from);
            const toIndex = indices.get(edge.to);
            degree[fromIndex] += 1;
            degree[toIndex] += 1;
            const label = simulation?.edgeNames?.[index];
            const rate = label === '折现' ? '÷' + Number((1 / Number(edge.rate)).toPrecision(8)) : edge.rate;
            return { ...edge, compared: simulation?.change === index, rate: label ? `${label} ${rate}` : rate, fromIndex, toIndex, paired: pairs.has(`${edge.to} ${edge.from}`) };
        });
        // 稠密图每个币种取若干代表性转出边，始终保留聚焦边和解路径。
        // 仅简化画布背景，数据表和原生算法始终收到全量边。
        background = null;
        if (links.length > 500) {
            background = new Set();
            const outgoing = graph.currencies.map(() => []);
            links.forEach(({ fromIndex }, index) => outgoing[fromIndex].push(index));
            const quota = Math.floor(500 / graph.currencies.length);
            for (const indices of outgoing) {
                const take = Math.min(quota, indices.length);
                for (let i = 0; i < take; ++i) background.add(indices[Math.floor(i * indices.length / take)]);
            }
        }
        empty.hidden = graph.currencies.length > 0;
        empty.textContent = error || '添加币种或导入草稿以查看有向图。';
        if (keep) redraw();
        else reset();
    }

    function updateRates(nextGraph) {
        // Quote snapshots keep the currency order and directed edge indices stable.
        const sameTopology = nextGraph && graph.currencies.length === nextGraph.currencies.length
            && graph.currencies.every((name, index) => name === nextGraph.currencies[index])
            && links.length === nextGraph.edges.length
            && links.every(({ from, to }, index) =>
                from === nextGraph.edges[index].from && to === nextGraph.edges[index].to);
        if (!sameTopology) {
            setGraph(nextGraph);
            return 0;
        }

        const changes = new Map();
        let newLabel = false;
        links.forEach((link, index) => {
            const { rate } = nextGraph.edges[index];
            if (link.rate === rate) return;
            const direction = Math.sign(Number(rate) - Number(link.rate));
            if (direction) changes.set(index, direction);
            link.rate = rate;
            newLabel = true;
        });
        graph = nextGraph;
        if (changes.size) {
            cycle.clear();
            clearRateChanges();
            rateChanges = changes;
            rateTimer = setTimeout(() => {
                clearRateChanges();
                redraw();
            }, rateHighlightMs);
        }
        if (newLabel) redraw();
        return changes.size;
    }

    return {
        setGraph,
        snapshot,
        updateRates,
        setCycle(edgeIds) {
            cycle = new Set(edgeIds);
            redraw();
        },
        focusCurrency(name) {
            focused = name;
            redraw();
        },
        zoomBy(factor) {
            scale = Math.min(4, Math.max(.45, scale * factor));
            redraw();
        },
        reset,
    };
}
