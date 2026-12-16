const maxCurrencies = 100;
const maxRates = 10000;
export const maxDraftBytes = 2 * 1024 * 1024;

export function isPositiveDecimal(text) {
    const match = text.match(/^\+?([0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u);
    return match !== null && /[1-9]/u.test(match[1]);
}

export function validCurrency(name) {
    return typeof name === 'string' && name.length > 0 && !/[\s\p{Cc}\p{Cs}]/u.test(name);
}

export function parseDraft(source) {
    if (new TextEncoder().encode(source).length > maxDraftBytes) throw new Error('图文本不能超过 2 MiB。');
    const text = source.replace(/^\uFEFF/u, '');
    const tokens = [];
    for (const token of text.matchAll(/[^ \t\r\n\f\v]+/gu)) {
        if (tokens.length >= 2 + maxCurrencies + 3 * maxRates) throw new Error('字段过多，请检查图的规模及重复内容。');
        tokens.push({ value: token[0], offset: token.index });
    }
    const fail = (i, message) => {
        const before = text.slice(0, tokens[i]?.offset ?? text.length);
        const line = (before.match(/\r\n?|\n/gu) ?? []).length + 1;
        throw new Error(`第 ${line} 行：${message}`);
    };
    const countPattern = /^\+?\d+$/u;
    if (!countPattern.test(tokens[0]?.value ?? '') || !countPattern.test(tokens[1]?.value ?? '')) {
        fail(0, '开头需要两个整数，分别表示币种数和兑换边数。');
    }
    const nodeCount = Number(tokens[0].value);
    const edgeCount = Number(tokens[1].value);
    if (nodeCount > maxCurrencies || edgeCount > maxRates) {
        fail(0, '图容量为 100 个币种、10,000 条兑换边。');
    }
    const expected = 2 + nodeCount + 3 * edgeCount;
    if (tokens.length !== expected) {
        fail(Math.min(tokens.length, expected), `声明 ${nodeCount} 个币种、${edgeCount} 条报价，应有 ${expected} 个字段，实际 ${tokens.length} 个。`);
    }
    const currencies = [];
    const names = new Set();
    for (let i = 2; i < 2 + nodeCount; ++i) {
        const name = tokens[i].value;
        if (!validCurrency(name)) fail(i, '币种名不能包含空白或控制字符。');
        if (names.has(name)) fail(i, '存在重复的币种名称。');
        currencies.push(name);
        names.add(name);
    }

    const pairs = new Set();
    const edges = [];
    for (let index = 2 + nodeCount; index < tokens.length; index += 3) {
        const from = tokens[index].value, to = tokens[index + 1].value, rate = tokens[index + 2].value;
        if (!names.has(from)) fail(index, '报价起点引用了尚未声明的币种。');
        if (!names.has(to)) fail(index + 1, '报价终点引用了尚未声明的币种。');
        if (!isPositiveDecimal(rate)) fail(index + 2, '汇率必须填写为正数。');
        const pair = `${from} ${to}`;
        if (pairs.has(pair)) fail(index, '存在重复的同向兑换边。');
        pairs.add(pair);
        edges.push({ from, to, rate });
    }
    return { currencies, edges };
}

export function serializeDraft({ currencies, edges }) {
    return [
        `${currencies.length} ${edges.length}`,
        ...currencies,
        ...edges.map(({ from, to, rate }) => `${from} ${to} ${rate}`),
        '',
    ].join('\n');
}

export function serializeSnapshot({ currencies, edges }) {
    const ids = new Map(currencies.map((name, id) => [name, id]));
    return [
        `${currencies.length} ${edges.length}`,
        ...currencies,
        ...edges.map(({ from, to, rate }) => `${ids.get(from)} ${ids.get(to)} ${rate}`),
        '',
    ].join('\n');
}
