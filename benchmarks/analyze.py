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
if meta.get('experiment') != 'layered-frontier-v1':
    raise ValueError('Use the analysis script matching this historical run to preserve its interpretation')
if not __debug__:
    raise RuntimeError('Run Python without -O to keep measurement checks enabled')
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
    assert {(int(r['seed']), int(r['repeat'])) for r in samples} == {
        (seed, rep) for seed in (20261202, 20261203, 20261204) for rep in range(1, 6)}
    assert float(row['min_seed_median_us']) == min(seed_medians)
    assert float(row['max_seed_median_us']) == max(seed_medians)
    assert abs(statistics.median(seed_medians) - float(row['median_us'])) < 1e-7

from matplotlib import font_manager

date = meta['started_at'][:10]
cn_font = next((font for font in ('Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', 'SimHei')
                if font in {entry.name for entry in font_manager.fontManager.ttflist}), None)


def caption(zh, en):
    return zh if cn_font else en


labels = {'dag_single': caption('指定起点 DAG', 'DAG single source'),
          'dag_all': caption('全部起点 DAG', 'DAG all sources'),
          'bf_pipeline': caption('Bellman–Ford 完整流程', 'Bellman-Ford pipeline')}
colors = {'dag_single': '#175fa1', 'dag_all': '#bd5627', 'bf_pipeline': '#007f70'}
markers = {'dag_single': 'o', 'dag_all': 's', 'bf_pipeline': '^'}
plt.rcParams.update({'font.size': 10, 'font.family': cn_font or 'DejaVu Sans', 'svg.fonttype': 'path',
                     'axes.spines.top': False, 'axes.spines.right': False,
                     'axes.edgecolor': '#a3b4c4', 'text.color': '#162839', 'axes.labelcolor': '#2e4356',
                     'xtick.color': '#405568', 'ytick.color': '#405568', 'axes.unicode_minus': False})
for series, title, xlabel, variable in [
    ('size', caption('币种规模对运行时间的影响    /    完全图 · K = n', 'Currency count, density = 1, K = n'),
     caption('币种数 n', 'Currencies n'), 'n'),
    ('steps', caption('步数上限对运行时间的影响    /    n = 100 · 密度 25%', 'Step budget, n = 100, density = 0.25'),
     caption('最多兑换次数 K', 'Maximum exchanges K'), 'k'),
    ('density', caption('兑换边数对运行时间的影响    /    n = 100 · K = 25', 'Edge count, n = 100, K = 25'),
     caption('有向边数 m', 'Directed edges m'), 'm'),
]:
    fig, axes = plt.subplots(1, 2, figsize=(11.8, 5.1), sharey=True)
    for profitable, ax in zip(['0', '1'], axes):
        for algorithm in labels:
            selected = [r for r in summary if r['series'] == series and r['profitable'] == profitable
                        and r['algorithm'] == algorithm and (series != 'size' or float(r['density_requested']) == 1)]
            selected.sort(key=lambda r: int(r[variable]))
            xs = [int(r[variable]) for r in selected]
            ys = [float(r['median_us']) / 1000 for r in selected]
            low = [float(r['min_seed_median_us']) / 1000 for r in selected]
            high = [float(r['max_seed_median_us']) / 1000 for r in selected]
            ax.plot(xs, ys, marker=markers[algorithm], markersize=5, color=colors[algorithm], label=labels[algorithm],
                    linestyle='--' if algorithm == 'dag_single' else '-', linewidth=1.95)
            ax.fill_between(xs, low, high, color=colors[algorithm], alpha=.13)
        ax.set_title(caption('全部倍率为 1', 'All rates equal 1') if profitable == '0'
                     else caption('只有 C0 → C1 的倍率为 1.01', 'Planted profitable 2-edge cycle'), pad=14, fontsize=11)
        ax.set_xlabel(xlabel, labelpad=7)
        if series == 'size':
            ax.set_xticks([10, 25, 50, 100])
        if series == 'steps':
            ax.set_xticks([1, 10, 25, 50, 75, 100])
        ax.set_yscale('log')
        if series == 'steps':
            ax.yaxis.set_major_locator(matplotlib.ticker.LogLocator(base=10, subs=(1, 2, 5)))
            ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda y, _: f'{y:g}'))
            ax.yaxis.set_minor_formatter(matplotlib.ticker.NullFormatter())
        ax.grid(True, axis='y', which='major', alpha=.25)
        ax.set_axisbelow(True)
    axes[0].set_ylabel(caption('每次调用耗时（毫秒，对数坐标）', 'Time per call (ms, log scale)'), labelpad=10)
    fig.suptitle(title, fontsize=15, fontweight='bold', y=.968)
    fig.legend(*axes[0].get_legend_handles_labels(), loc='lower center', bbox_to_anchor=(.5, .066),
               ncol=3, frameon=False, columnspacing=3.5)
    note = caption('每种子计时 5 批，取 3 个种子中位数的中位数。色带表示种子中位数范围。',
                   'Median of 3 seed medians (5 batches per seed). Band shows the seed-median range.')
    fig.text(.5, .025, f'raw.csv    /    {date}    /    GCC -O2    /    {note}', ha='center', fontsize=9, color='#4b657b')
    fig.tight_layout(rect=(.012, .137, .988, .93), w_pad=2.8)
    fig.savefig(folder / (series + '.png'), dpi=240)
    fig.savefig(folder / (series + '.svg'), metadata={'Date': meta['finished_at']})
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
cpu = str(meta.get('hardware', {}).get('cpu') or meta['cpu']).strip()
ram = meta.get('hardware', {}).get('ram_bytes')
ram_text = f'{ram / 1024**3:.1f} GiB' if ram else '未读取'
report = f'''# 套汇算法性能实验与复杂度分析

本次采集从 {meta['started_at']} 到 {meta['finished_at']}，以本地时区为准。实验编号为 ARB-PERF-{date.replace("-", "")}-01。

## 1. 结论与适用范围

在 {cpu} 上用 GCC -O2 编译。对 100 个币种、9,900 条有向边、K = 100 且只有 C0 → C1 一条边的倍率大于 1 的图，指定起点 DAG、全起点 DAG、Bellman–Ford 完整流程每次调用的耗时中位数分别为 **{ms(large['dag_single'])} ms、{ms(large['dag_all'])} ms、{ms(large['bf_pipeline'])} ms**。全起点与指定起点的耗时比为 {ratio:.2f}。

**这类输入很适合剪枝。** 盈利闭环必经 C0 → C1，旋转到最小编号后起点只能是 C0。两个 DAG 模式实际都只需处理一个起点。所有倍率均为 1 时，两者都可在预处理后结束。多条边都有增益时仍可能要处理全部起点。不能把这组时间推广到任意稠密图。

## 2. 计时范围

- `dag_single` 从 C0 出发，求最多 K 步的最优盈利回程。
- `dag_all` 覆盖所有起点，按收益率比较，合并同一闭合游走的不同起点旋转。
- `bf_pipeline` 调用 detectArbitrage，存在候选时继续 recoverCycle 和 evaluateCycle。目标是给出一个经复核的负环候选，未限制步数或指定起点。
- 三个方法在同一进程用 steady_clock 计时，包含各自公开接口的校验、分配、复制、对数、求解、恢复与复核。编译、生成图、文件读写、新建进程、HTTP 和网页绘制均在计时范围外。
- 本金为 100，每笔费率为 0。使用 -O2 和 -DNDEBUG，与 npm 的 Release 构建一致。Windows 采用静态链接。

## 3. 复现与统计

操作系统为 {meta['platform']}，逻辑处理器有 {meta['logical_cpus']} 个，内存为 {ram_text}。编译器为 {meta['compiler'].splitlines()[0]}。Git 基线为 `{meta['git_head']}`。本次实际参与编译的源文件散列和命令见 [environment.json](environment.json)，以工作区内容为准。

1. 在源码根目录运行 `python benchmarks/run.py --output build/perf-new`，目标目录应为空。需要 Python 3 和 GCC。
2. 安装有 Matplotlib 时，运行 `python benchmarks/analyze.py build/perf-new`。分析程序会校验原始数据的 SHA-256、判定结果、批次和统计量。
3. 参见 [原始计时](raw.csv)、[汇总](summary.csv) 和 [分析校验](analysis-validation.json)。25 种规模、密度和步数的组合分别测试两种盈利状态、三个种子、三种方法和五个计时批次，得到 2,250 行原始计时、150 行汇总。

固定种子为 20261202、20261203、20261204。使用 mt19937 和 Fisher–Yates 洗牌，按种子轮换执行顺序。每一配置预热 3 次，自适应校准每批调用次数，目标为 10 ms，最多 4,096 次。每批记录平均单次耗时，先取每个种子 5 批的中位数，再取 3 个种子中位数的中位数。图中色带展示这 3 个中位数的最小到最大值。完全图可能出现完全相同的拓扑。机器未锁频，CPU 未独占，小幅差异应谨慎解释。

## 4. 数据构造与检查

无自环、无平行同向边。先用有向环覆盖所有节点并加入 C1 → C0，再按种子补边。目标边数为 round(密度 × n × (n − 1)) 与骨架边数的较大值。n = 10、请求密度为 0.05 时，实际有 11 条边。CSV 同时记录请求密度和实际密度。

无盈利组全部倍率为 1。盈利组只有 C0 → C1 的倍率为 1.01，其余为 1，故存在 1% 收益的两步闭环。每次计时都检查有无机会的判定。K = 1 时 DAG 应无盈利回程，BF 仍可找到两步环。路径与最优值另由独立算法验证。

## 5. 币种规模

下表采用有盈利环的完全图，K = n。

{chr(10).join(tables)}

![币种规模实验](size.png)

从 10 到 100 个币种，全起点 DAG 耗时之比约为 {scale_ratio:.2f}。n、m 和 K 同时变化，无法单独归因于 n。

## 6. 步数上限

固定 n = 100、m = 2,475，密度为 25%，下表采用有盈利环组。

{chr(10).join(steps_table)}

![兑换步数实验](steps.png)

DAG 在每层仅扩展上一层改善过的顶点。随着 K 增大，潜在层数和前驱表容量增加。固定的图校验、对数和回程距离开销也会影响总时长。BF 没有 K 参数，各行重复测量同类任务。K = 1 时两者目标不同。

## 7. 边数

固定 n = 100、K = 25，下表采用有盈利环组。请求密度为 0.01 时受骨架约束，实际有 101 条边。

{chr(10).join(density_table)}

![兑换边数实验](density.png)

## 8. 提前终止

在 n = 100、m = 9,900 的完全图中，BF 无盈利组耗时为 {ms(no_cycle_bf)} ms，有盈利组为 {ms(yes_cycle_bf)} ms，时间比为 {bf_ratio:.2f}。全部倍率为 1 时，BF 第一轮没有松弛，即可提前结束。有盈利环时需执行至第 n 轮，并继续恢复和复核。

## 9. 当前实现的复杂度

记 n 为币种数，m 为有向边数，K 为步数上限，S 为真正处理的起点数，L 为恢复路线长度。固定起点 S ≤ 1，全起点 S ≤ n。以下按名称长度有界、哈希表平均常数时间分析。用 Q 表示固定容量端点位图占用的机器字数，本版为 100 × 100 位。

### 9.1 图与校验

`validateGraph` 用哈希集合检查币种名，核对名称到编号的映射，用位图检查每个有序端点对。平均时间 O(n + m + Q)，辅助空间 O(n + Q)。若推广到可变容量 C，位图成本为 Θ(C²) 位。

`findCurrency` 平均 O(1)，`addCurrency` 平均摊销 O(1)，`setExchangeRate` 线性查找已有报价，耗时 O(m)。文本输入长度为 B 时，解析、保存与回读还需计入 O(B) 的文本处理以及文件系统开销。

### 9.2 分层 DAG

图预处理、建立正反邻接表和对数权值需 O(n + m + Q)，初始化复用的前驱表需 O(Kn)。每个起点先反向 BFS，最多检查 n 个节点、m 条边。每层复制和比较 n 个得分，只扫描上一层有改进的顶点出边。设 a(s,k) 为该层实际扫描边数，k_s 为执行的层数。

- 总时间上界为 O(Q + Kn + (S+1)(n+m) + Σ_s Σ_k (n + a(s,k)))，其中 k ≤ k_s ≤ K。
- 最坏固定起点为 O(Q + K(n+m))，全起点为 O(Q + nK(n+m))。当 K = n、m = Θ(n²) 时，主循环的上界分别为 O(n³) 和 O(n⁴)。
- 恢复和逐笔复核最多需要 O(K)。额外空间为 O(Q + Kn + m)，包括前驱、图副本、邻接表、对数权值、BFS 队列和滚动得分。不同起点复用前驱空间，无需复制 K 份边。
- int 占 4 字节时，n = 100、K = 100 的前驱表共 40,400 字节，约 39.45 KiB。这只计算前驱表容量。

### 9.3 Bellman–Ford 和简单闭环

BF 的建权、候选恢复和复核包含常数次图校验。最多 n 轮各扫描 m 条边，整条流程上界 O(Q + n + m + nm)，额外空间 O(Q + n + m)。首轮即可退出的输入只需 O(Q + n + m)。

简单环检索使用回溯和反向最短步数剪枝，未经限制的搜索量可随 n 阶乘增长。记 T 为实际扫描的邻接边数（最多 50,000），R 为最多保留的路线数（30），H = min(n,K)。每次尝试入榜可能需要 O(H) 的复核和 O(R) 的有序插入。保守总上界为 O(Q + (S+1)(n+m) + T(H+R))，额外空间 O(Q + n + m + RH)。达到上限且仍有未搜索的分支时，结果只代表已搜索范围。这组进程内实验没有对简单环计时。

## 10. 使用限制

报告描述合成图上的单进程耗时，未采集峰值内存、浏览器交互或网络耗时。解释图表时应同时说明编译选项、输入构造、计时边界和各方法的求解目标。改变硬件、编译器或算法后，应在新目录重新采集。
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
