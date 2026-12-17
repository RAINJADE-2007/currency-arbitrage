import { simulations } from './simulations.js';

// 示例提示只给出教学预期。实际检测、利润和路径全部来自原生求解器。
export const examples = {
    network_cross: {
        label: '大网 · 多币种闭环', note: '合成实验。没有盈利的双向往返，试着增加步数，或加上每笔费用再比较。',
        cases: [
            ['2 步', '', 2, 0, null], ['3 步', '', 3, 0, 100.269228132],
            ['6 步', '', 6, 0, 100.9216561917564], ['6 步 · 费率 0.2%', '', 6, 0.2, null],
        ], preferred: 2,
    },
    network_routes: { label: '大网 · 多路线套汇', note: '合成对照组。特意保留双向盈利报价，重复兑换会放大模拟收益。' },
    network_demo: { label: '大网 · 无套汇基准', note: '19 个币种、43 条报价。对照大网，检查有环却无盈利的情况。' },
    profitable: { label: '题目盈利示例', note: '三次兑换回到 USD，零手续费时预期收益 6.4%。', cases: [
        ['2 步', 'USD', 2, 0, null], ['3 步', 'USD', 3, 0, 106.4], ['6 步', 'USD', 6, 0, 113.2096],
    ], preferred: 1 },
    no_arbitrage: { label: '有环但亏损', note: '闭环乘积为 0.931，预期没有盈利回程。' },
    break_even: { label: '盈亏平衡', note: '闭环乘积等于 1，正好盈亏平衡。' },
    disconnected: { label: '不连通图', note: 'AAA、BBB、CCC 所在分量有盈利闭环，试试改变起点。' },
    near_threshold: { label: '接近收益阈值', note: '单圈乘积 1.00000000001。负环候选可能无法通过最终收益阈值。' },
    invalid_rate: { label: '非法汇率', note: '汇率为 0，应拒绝解析。可在检查工具中调用 C++ 检验。' },
};

// [按钮名, 起点（空为全部）, 最多步数, 每笔费率百分数, 预期回程（null 表示不达标）]
export const classroom = {
    '01_small_profit': {
        label: '01 · 小幅盈利', note: '三步兑换，观察 0.8% 的小幅收益。',
        cases: [['3 步', 'USD', 3, 0, 100.8]],
    },
    '02_no_profit': {
        label: '02 · 有环却亏损', note: '与第 1 组只差一条报价。理论回程 97.92 USD，不应报告盈利。',
        cases: [['3 步', 'USD', 3, 0, null]],
    },
    '03_fee_sensitive': {
        label: '03 · 手续费的影响', note: '每笔都要扣费，试试 2% 能否抵消原来的 3.68% 收益。',
        cases: [['零手续费', 'USD', 3, 0, 103.68], ['每笔 2%', 'USD', 3, 2, null]],
    },
    '04_competing_routes': {
        label: '04 · 两条路线竞争', note: '比较两步、三步和六步的最优回程，再检索去重后的简单环。',
        cases: [['2 步', 'USD', 2, 0, 100.8], ['3 步', 'USD', 3, 0, 104], ['6 步', 'USD', 6, 0, 108.16]],
        preferred: 1,
    },
    '05_disconnected': {
        label: '05 · 不同起点', note: '两个分量互不连通。观察盈利闭环能否从 USD 抵达。',
        cases: [['仅 USD', 'USD', 3, 0, null], ['全部币种', '', 3, 0, 120]],
    },
    '06_step_limit': {
        label: '06 · 步数限制', note: '必须兑换四次才能回到起点。',
        cases: [['3 步', 'USD', 3, 0, null], ['4 步', 'USD', 4, 0, 103.68]],
        preferred: 1,
    },
};

export const samples = { ...examples, ...classroom, ...simulations };
export function samplePath(key) {
    if (!Object.hasOwn(samples, key)) throw new Error('找不到该样例。');
    const folder = Object.hasOwn(simulations, key) ? 'methods/' : Object.hasOwn(classroom, key) ? 'classroom/' : '';
    return `data/${folder}${key}.txt`;
}
