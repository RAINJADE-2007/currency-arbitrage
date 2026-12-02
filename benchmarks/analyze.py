"""Render inspectable performance figures and a source-backed Chinese report from saved CSV."""
import argparse
import csv
import json
from pathlib import Path
import statistics
import hashlib
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

parser = argparse.ArgumentParser()
parser.add_argument('directory')
args = parser.parse_args()
folder = Path(args.directory).resolve()
with (folder / 'summary.csv').open(encoding='utf-8', newline='') as f:
    summary = list(csv.DictReader(f))
with (folder / 'raw.csv').open(encoding='utf-8', newline='') as f:
    raw = list(csv.DictReader(f))
meta = json.loads((folder / 'environment.json').read_text(encoding='utf-8'))
assert hashlib.sha256((folder / 'raw.csv').read_bytes()).hexdigest() == meta['raw_sha256']
assert len(raw) == 2250 and len(summary) == 150
for row in raw:
    expected = row['profitable'] == '1' and (row['algorithm'] == 'bf_pipeline' or int(row['k']) >= 2)
    assert (row['found'] == '1') == expected
    assert float(row['us_per_call']) > 0 and 1 <= int(row['iterations']) <= 4096
for row in summary:
    samples = [r for r in raw if all(r[k] == row[k] for k in
               ['series', 'n', 'm', 'density_requested', 'k', 'profitable', 'algorithm'])]
    seed_medians = [statistics.median(float(r['us_per_call']) for r in samples if r['seed'] == seed)
                    for seed in sorted({r['seed'] for r in samples})]
    assert len(samples) == 15 and len(seed_medians) == 3
    assert abs(statistics.median(seed_medians) - float(row['median_us'])) < 1e-7

labels = {'dag_single': 'DAG single source', 'dag_all': 'DAG all sources', 'bf_pipeline': 'Bellman-Ford pipeline'}
colors = {'dag_single': '#2563a6', 'dag_all': '#b05b19', 'bf_pipeline': '#288064'}
plt.rcParams.update({'font.size': 10, 'svg.fonttype': 'none', 'axes.spines.top': False, 'axes.spines.right': False})
for series, title, xlabel, variable in [
    ('size', 'Currency count scaling: density=1, K=n', 'Currencies n (count)', 'n'),
    ('steps', 'Step budget scaling: n=100, density=0.25', 'Maximum exchanges K (count)', 'k'),
    ('density', 'Edge count scaling: n=100, K=25', 'Directed edges m (count)', 'm'),
]:
    fig, axes = plt.subplots(1, 2, figsize=(11.8, 4.6), sharey=True)
    for profitable, ax in zip(['0', '1'], axes):
        for algorithm in labels:
            selected = [r for r in summary if r['series'] == series and r['profitable'] == profitable
                        and r['algorithm'] == algorithm and (series != 'size' or float(r['density_requested']) == 1)]
            selected.sort(key=lambda r: int(r[variable]))
            xs = [int(r[variable]) for r in selected]
            ys = [float(r['median_us']) / 1000 for r in selected]
            low = [float(r['min_seed_median_us']) / 1000 for r in selected]
            high = [float(r['max_seed_median_us']) / 1000 for r in selected]
            ax.plot(xs, ys, marker='o', markersize=4, color=colors[algorithm], label=labels[algorithm])
            ax.fill_between(xs, low, high, color=colors[algorithm], alpha=.12)
        ax.set_title('No profitable cycle (all rates=1)' if profitable == '0' else 'Planted profitable 2-edge cycle')
        ax.set_xlabel(xlabel)
        ax.set_yscale('log')
        ax.grid(True, which='major', alpha=.2)
        ax.legend(fontsize=8)
    axes[0].set_ylabel('Public API time per call (ms, log scale)')
    fig.suptitle(title, fontsize=13)
    fig.text(.5, .015, 'Source: raw.csv, 2026-12-02; -O2; median of 3 seed medians (5 batches/seed). Band: seed-median min–max.',
             ha='center', fontsize=8)
    fig.tight_layout(rect=(0, .05, 1, .94))
    fig.savefig(folder / (series + '.png'), dpi=220)
    fig.savefig(folder / (series + '.svg'))
    plt.close(fig)

def get(series, algorithm, n=100, k=100, density=1, profitable=1):
    matches = [r for r in summary if r['series'] == series and r['algorithm'] == algorithm and int(r['n']) == n
               and int(r['k']) == k and float(r['density_requested']) == density and int(r['profitable']) == profitable]
    assert len(matches) == 1
    return matches[0]

def ms(row):
    return f"{float(row['median_us']) / 1000:.4f}"

tables = []
tables.append('| 币种数 n | 边数 m | 单起点 DAG（ms） | 全起点 DAG（ms） | BF 完整流程（ms） |\n|---:|---:|---:|---:|---:|')
for n in [10, 25, 50, 100]:
    rs = [get('size', a, n=n, k=n) for a in labels]
    tables.append(f"| {n} | {rs[0]['m']} | " + ' | '.join(ms(r) for r in rs) + ' |')
steps_table = ['| K | 单起点 DAG（ms） | 全起点 DAG（ms） | BF 完整流程（ms） |', '|---:|---:|---:|---:|']
for k in [1, 5, 10, 25, 50, 100]:
    rs = [get('steps', a, k=k, density=.25) for a in labels]
    steps_table.append(f'| {k} | ' + ' | '.join(ms(r) for r in rs) + ' |')
density_table = ['| 请求密度 | 实际边数 m | 单起点 DAG（ms） | 全起点 DAG（ms） | BF 完整流程（ms） |', '|---:|---:|---:|---:|---:|']
for density in [.01, .05, .1, .25, .5, .75, 1]:
    rs = [get('density', a, k=25, density=density) for a in labels]
    density_table.append(f"| {density:.2f} | {rs[0]['m']} | " + ' | '.join(ms(r) for r in rs) + ' |')
large = {a: get('size', a) for a in labels}
small = {a: get('size', a, n=10, k=10) for a in labels}
ratio = float(large['dag_all']['median_us']) / float(large['dag_single']['median_us'])
scale_ratio = float(large['dag_all']['median_us']) / float(small['dag_all']['median_us'])
no_cycle_bf = get('size', 'bf_pipeline', profitable=0)
yes_cycle_bf = get('size', 'bf_pipeline')
bf_ratio = float(yes_cycle_bf['median_us']) / float(no_cycle_bf['median_us'])
cpu = meta.get('hardware', {}).get('cpu', meta['cpu'])
ram = meta.get('hardware', {}).get('ram_bytes')
ram_text = f'{ram / 1024**3:.1f} GiB' if ram else '未读取'
report = f'''# 套汇算法性能实验与复杂度分析

实验编号：ARB-PERF-20261202-01。采集时间：{meta['started_at']} 至 {meta['finished_at']}。本报告数据全部来自本机实际执行，未用理论复杂度推造耗时。

## 1. 可引用结论

在 {cpu} 上，以 GCC -O2 编译现有 C++ 核心，在100币种、9900条有向边、K=100且存在盈利环的数据上，单起点DAG、全起点DAG和Bellman–Ford完整流程的每次调用时间中位数分别为 **{ms(large['dag_single'])} ms、{ms(large['dag_all'])} ms、{ms(large['bf_pipeline'])} ms**。统计量为三个固定种子的批次中位数再取中位数，每种子五个计时批次。全起点DAG约为单起点的{ratio:.2f}倍。两种算法求解目标不同，这不是等价任务下的胜负排名。

## 2. 实验对象与计时边界

- dag_single：solveLayeredDag(graph, 0, K, 0, 100, ...)，只求从C0出发、最多K步的最优盈利回程路线。
- dag_all：solveLayeredDag(graph, -1, K, 0, 100, ...)，枚举所有起点，比较相对收益率。
- bf_pipeline：detectArbitrage → 有候选时recoverCycle → evaluateCycle，求一条经复核的盈利闭环，不保证给定K内最优。没有候选时不恢复、不复核。
- 使用steady_clock在同一C++进程内计时。包含公开接口内部图校验、内存分配、图复制、对数变换、求解、路径恢复与收益复核。排除数据生成、编译、文件读写、进程启动、Node HTTP和浏览器渲染。
- 本轮专门使用-O2、-DNDEBUG优化构建，Windows静态链接。现有npm常规构建没有-O2，故不能直接把本报告耗时当成当前网页端到端耗时。

## 3. 环境与可复现性

- 操作系统：{meta['platform']}。
- CPU：{cpu}；逻辑处理器数：{meta['logical_cpus']}；物理内存：{ram_text}。
- 编译器：{meta['compiler'].splitlines()[0]}。
- 代码基线：{meta['git_head']}，工作区包含未提交修改。各参与编译源码、头文件和实验驱动的SHA-256，以及实际编译命令见environment.json。
- 原始数据raw.csv：2250行计时记录；summary.csv：150行算法配置汇总。25种(n,密度,K)配置×2种盈利状态×3种子×3算法×5批次。
- 随机种子：20261202、20261203、20261204。生成器使用mt19937与显式Fisher–Yates洗牌，算法执行顺序按种子轮换。
- 每个算法配置预热3次，自适应校准批量，每批尽量达到10 ms，上限4096次调用，再记录5个批次的每次调用平均时间。中位数跨批次统计；不是2250次单独进程启动，也不是2250个相互独立样本。
- 三个种子在完全图或只保留固定骨架时可能产生相同拓扑，因此不能宣称每个配置都有三个独立图实例。
- CPU未独占，未锁定频率；结果受后台负载、缓存和系统调度影响。不外推到其他硬件，也不据此拟合确定的复杂度指数。

复现：在项目根目录运行 python benchmarks/run.py --output docs/performance/新的空目录，再运行 python benchmarks/analyze.py docs/performance/新的空目录。已有非空数据目录会拒绝覆盖。需要Python与Matplotlib；构建时需要GCC。

## 4. 数据集与正确性约束

图不含自环与平行同向边。先建立覆盖所有节点的有向环，再确保1→0存在，使C0→C1→C0可闭合，再按种子添加其他边。目标边数取round(density×n(n−1))与骨架边数的较大值。实际密度随raw.csv记录；例如n=10、请求密度0.05时实际为11条边，而不是4或5条边。

无盈利组的汇率全为1，所有回程收益为0；盈利组仅把C0→C1设为1.01，其余为1，植入收益率1%的两边环。手续费为0，本金100。所有计时调用都检查机会判定是否符合已知构造；K=1时DAG应无盈利回程，而BF仍能找到两边环。完整最优收益和路径正确性由既有独立穷举测试覆盖，不把计时中的布尔检查冒充完整最优性证明。

两组数据是受控基准：正例迫使BF持续松弛，反例使BF能首轮提前结束。它们不是现实汇率分布，也不是全部最坏输入。增加K和枚举起点后，可重复利用盈利环，因此输出路线长度、收益均可能不同。

## 5. 规模实验

固定请求密度1（有向完全图），K=n，以下均为有盈利环组。时间单位ms，展示四位小数；更高精度和跨种子范围见CSV。

{chr(10).join(tables)}

![规模实验](size.png)

从10到100币种，当前全起点DAG实测耗时增加约{scale_ratio:.2f}倍。n、m和K在本组同时变化，不能把这个倍数解释为只增加币种数的独立效果。

## 6. 步数实验

固定n=100，m=2475，请求密度0.25，有盈利环组。

{chr(10).join(steps_table)}

![兑换步数实验](steps.png)

K=1时DAG与BF的判定目标不同，不应根据该行计算等价任务加速比。BF根本没有K参数，各K行是同一类任务的重复测量，其波动反映重复实验噪声。DAG在每层扫描边表，随着K增加，计时与前驱存储均增加，但图校验等固定开销使总时间不要求严格线性。

## 7. 边密度实验

固定n=100、K=25，有盈利环组。请求密度0.01受固定骨架约束，实际边数为101。

{chr(10).join(density_table)}

![边数实验](density.png)

## 8. 提前终止与算法目标

在n=100、m=9900条件下，BF无盈利组为{ms(no_cycle_bf)} ms，有盈利组为{ms(yes_cycle_bf)} ms，后者约为前者的{bf_ratio:.2f}倍。无盈利组全1汇率使第一轮没有松弛，BF提前终止；有盈利环则运行至第n轮，并额外恢复、复核。这说明输入结构与提前终止对常数和实测时间有很大影响。

BF回答全图是否存在候选并给出一条路线；DAG回答指定起点/全部起点与K约束下的最优回程。K=n、枚举全部起点在精确算术下可覆盖盈利简单环，但本程序还设浮点容差和收益阈值，二者不应被描述为所有数值边界都严格等价。

## 9. 当前实现的复杂度

令n为币种数，m为有向报价数，K为兑换上限，S为枚举起点数（单起点S=1，全起点S=n），L为恢复路线长度（DAG中L≤K）。以下按名称长度有界、unordered_map和unordered_set平均常数查找分析；恶意哈希冲突或任意长名称需额外计入。

### 9.1 图校验不能忽略

src/graph.cpp的validateGraph用unordered_set查币种、unordered_map核对编号，用std::set<pair<int,int>>检查重复边。平均时间V=O(n+m log(m+1))，辅助空间O(n+m)。因此当前完整接口的复杂度不能只写成纯松弛循环复杂度。

### 9.2 分层DAG

状态D[k,v]是从指定起点恰好兑换k次到v的最大对数收益。转移D[k,v]=max(D[k−1,u]+ln(q(u,v)))。层号严格递增，0…K是拓扑序；所有到同一(k,v)的后续可选交易相同，因此只保留最优前缀不损失最优解。

每起点分配(K+1)×n前驱表，耗时O(Kn)。每层清空n个得分并扫描m条边，K层耗时O(K(n+m))；回溯O(K)。进入接口校验、复制图和计算对数需要O(V+n+m)，最终有盈利路线时evaluateCycle还校验整图并用O(L)复核。合计：

- 单起点完整接口：O(n+m log(m+1)+K(n+m))。
- 枚举S起点完整接口：O(n+m log(m+1)+S K(n+m))。
- 全起点S=n：O(n+m log(m+1)+nK(n+m))。
- 辅助空间：O(Kn+n+m)，通常写O(Kn+m)。各起点依次处理并复用生命周期，不乘S。

两行滚动得分只需O(n)，但保存路径的前驱表仍需O(Kn)，不能把整个算法空间写成O(n)。没有真正复制K层边表，因此不占O(Km)的边存储。

当K=n且m=Θ(n²)时，单起点主循环O(n³)，全起点主循环O(n⁴)；稀疏图m=Θ(n)时分别为O(n²)、O(n³)。n≤100的容量限制不意味着扩展成本可以忽略。

### 9.3 Bellman–Ford完整流程

buildLogWeights先校验再计算m个负对数。detectArbitrage最多n轮，每轮m条边，O(nm)。有候选时recoverCycle先校验，再倒追和恢复至多n条边；evaluateCycle再次校验并复核路线。整条流程最坏平均时间O(n+m log(m+1)+nm)，辅助空间O(n+m)。全1反例首轮提前结束，时间可降至O(n+m log(m+1))，且不进入恢复和复核。

### 9.4 图管理与文件操作

findCurrency平均O(1)，addCurrency均摊平均O(1)，setExchangeRate因线性查重/更新为O(m)。这些结论忽略有界名称的字符处理成本。parseGraph解析输入后调用validateGraph，若输入文本长度为B，则平均O(B+n+m log(m+1))；saveToFile还生成文本并写入、读回比对，平均O(B+n+m log(m+1))，另有文件系统开销。浏览器排序与绘图不包含在本轮计时中。

### 9.5 空间量级示例（理论估算，不是实测峰值内存）

前驱表payload为(K+1)n×sizeof(int)字节；两行得分为2n×sizeof(long double)，另有m个对数、图副本、校验集合、向量对象和分配器开销。若int为4字节，n=100、K=100时仅前驱整数payload为40400字节，约39.45 KiB；只算前驱表不能代表整个进程内存。本轮未采集RSS或峰值内存，因此不提供伪造的内存实测数值。

## 10. 报告引用建议与限制

可引用：本项目性能实验ARB-PERF-20261202-01，2026-12-02，raw.csv、summary.csv及environment.json，图1规模、图2步数、图3边数。引用时同时注明硬件、-O2、计时边界、输入构造及统计量。

本轮未测并发、HTTP端到端、交互渲染、真实交易网络和峰值内存；不宣称已经完成这些场景的性能验收。理论空间复杂度与前驱表容量估算已给出，硬件或编译选项变更后应重新采集时间数据。不得把本轮计时当作算法正确性测试的替代。
'''
(folder / 'REPORT.md').write_text(report, encoding='utf-8')
(folder / 'analysis-validation.json').write_text(json.dumps({
    'raw_rows': len(raw), 'summary_rows': len(summary), 'checks': ['raw SHA-256', 'all expected classifications',
    'positive timings', 'batch bounds', '3 seeds x 5 batches per summary', 'independent summary recomputation'],
    'all_passed': True, 'analyzer_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    'matplotlib': matplotlib.__version__,
}, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'report': str(folder / 'REPORT.md'), 'dense_n100_positive_ms': {a: ms(r) for a, r in large.items()},
                  'all_to_single_ratio': ratio, 'bf_positive_to_negative_ratio': bf_ratio}, ensure_ascii=False, indent=2))
