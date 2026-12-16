"""Redraw the teaching diagram and timing comparison into a new directory (Matplotlib)."""
from decimal import Decimal
import argparse
import json
from pathlib import Path
from statistics import median

import matplotlib as mpl
mpl.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / 'docs/optimization/2026-12-16'
INK, MUTED, FAINT = '#102d46', '#476175', '#c3d1da'
GREEN, BLUE, OLD = '#007665', '#34629c', '#697e90'


def save(fig, target):
    for ext in ('png', 'svg'):
        fig.savefig(target.with_suffix('.' + ext), dpi=210, facecolor='white', metadata={'Date': None} if ext == 'svg' else {})
    plt.close(fig)


def layers(output):
    tokens = iter((ROOT / 'data/profitable.txt').read_text(encoding='utf-8-sig').split())
    assert next(tokens) == next(tokens) == '3'
    names = [next(tokens) for _ in range(3)]
    rates = {(next(tokens), next(tokens)): Decimal(next(tokens)) for _ in range(3)}
    route = names + [names[0]]
    amounts = [Decimal(100)]
    for u, v in zip(route, route[1:]):
        amounts.append(amounts[-1] * rates[u, v])
    assert amounts[-1] == Decimal('106.4')

    fig = plt.figure(figsize=(11.6, 4.6))
    ax = fig.add_axes([0, 0, 1, 1], xlim=(0, 11.6), ylim=(0, 4.6))
    ax.axis('off')
    pos = {name: 3.35 - i * 1.14 for i, name in enumerate(names)}
    xs = [1.12, 4.24, 7.36, 10.48]
    for k, x in enumerate(xs):
        ax.text(x, 4.2, f'第 {k} 层', ha='center', va='center', color=INK, fontsize=17, weight='bold')
        for name, y in pos.items():
            active = name == route[k]
            ax.add_patch(FancyBboxPatch((x-.75, y-.35), 1.50, .70, boxstyle='round,pad=.025,rounding_size=.12',
                                       facecolor=GREEN if active else '#f4f7fa', edgecolor=GREEN if active else FAINT,
                                       linewidth=1.35, zorder=5))
            ax.text(x, y, name, ha='center', va='center', color='white' if active else MUTED,
                    fontsize=16, weight='bold', zorder=6)
        ax.text(x, .28, f'{amounts[k].normalize():f} {route[k]}', ha='center', va='center',
                color=GREEN, weight='bold', fontsize=16)

    for highlight in (False, True):
        for k in range(3):
            for (u, v), value in rates.items():
                if (u == route[k] and v == route[k+1]) != highlight:
                    continue
                x1, x2 = xs[k]+.8, xs[k+1]-.8
                y1, y2 = pos[u], pos[v]
                if highlight:
                    ax.plot([x1, x2-.04], [y1, y2], color='white', lw=6, zorder=2)
                ax.add_patch(FancyArrowPatch((x1, y1), (x2, y2), arrowstyle='-|>',
                                            color=GREEN if highlight else FAINT, mutation_scale=16 if highlight else 12,
                                            lw=2.5 if highlight else 1.3, zorder=3 if highlight else 1))
                if highlight:
                    ax.text((x1+x2)/2, (y1+y2)/2, f'×{value}', ha='center', va='center', fontsize=14,
                            bbox=dict(boxstyle='round,pad=.16', fc='white', ec='none'), color=GREEN, zorder=4)
    save(fig, output / 'layers')


def comparison(output):
    versions = json.loads((RUN/'versions.json').read_text(encoding='utf-8'))
    raw = next(c['raw_ms'] for c in versions['cases'] if c['case'] == 'mixed_all')
    http = json.loads((RUN/'http.json').read_text(encoding='utf-8'))['data']
    fig = plt.figure(figsize=(12.4, 4.95))
    for a, title, scope, labels, values, colors, ticks in (
        (.03, '全起点限步求解', '100 个币种，9,900 条混合报价，K = 100',
         ['旧默认', '旧版 -O2', '新版 -O2'], [median(raw[k]) for k in ('before', 'before_o2', 'after')],
         [OLD, BLUE, GREEN], [0, 2000, 4000, 6000]),
        (.54, '连续解析六份课堂文件', '各版预热后顺序发出六次本机请求',
         ['旧默认', '新版 -O2'], [median(http[k]['batch_ms']) for k in ('before', 'after')],
         [OLD, GREEN], [0, 100, 200, 300]),
    ):
        fig.text(a, .91, title, fontsize=18, weight='bold', color=INK)
        fig.text(a, .81, scope, fontsize=13, color=MUTED)
        ax = fig.add_axes([a+.107, .22, .337, .51])
        ys = [2, 1, 0] if len(values) == 3 else [1.7, .3]
        ax.barh(ys, values, height=.47, color=colors, zorder=2)
        bound = max(values)
        ax.set(xlim=(0, bound*1.29), ylim=(-.55, 2.55), yticks=ys, yticklabels=labels, xticks=ticks)
        ax.grid(axis='x', color='#e3e9ee', zorder=0)
        ax.spines[:].set_visible(False)
        ax.tick_params(axis='both', length=0, labelsize=12, colors=MUTED, pad=7)
        for y, val, color in zip(ys, values, colors):
            ax.text(val + bound*.029, y, f'{val:,.1f}', ha='left', va='center', color=INK if color != GREEN else GREEN,
                    fontsize=13, weight='bold')
    fig.text(.03, .035, '独立进程耗时中位数（毫秒）', fontsize=13, color=MUTED)
    fig.text(.54, .035, '本机 HTTP 总耗时中位数（毫秒）', fontsize=13, color=MUTED)
    save(fig, output / 'comparison')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    out = parser.parse_args().output
    out.mkdir(parents=True, exist_ok=False)
    families = {e.name for e in font_manager.fontManager.ttflist}
    font = next((n for n in ('Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', 'SimHei') if n in families), None)
    if not font:
        raise SystemExit('Install a supported Chinese font to render this report.')
    plt.rcParams.update({'font.family': font, 'svg.fonttype': 'path', 'svg.hashsalt': 'B13-20261216'})
    layers(out)
    comparison(out)
