#include "solver_internal.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace {
struct Transition {
    long double gain;
    int to;
    int id;
};
}

// 第 k 层的每个改进都来自第 k-1 层。得分滚动存储，前驱按「层 × 终点」保存。
Status solveLayeredDag(const ExchangeGraph& graph, int start, int maxSteps,
                       long double feePercent, long double amount,
                       ExchangeCycle& cycle, ArbitrageReport& report,
                       DagDiagnostics* diagnostics) {
    using namespace arbitrage_detail;
    PreparedGraph plan;
    const Status valid = prepare(graph, start, maxSteps, feePercent, amount, plan);
    if (valid != Status::Ok) return valid;
    const int n = static_cast<int>(graph.currencies.size());
    const long double unreachable = -std::numeric_limits<long double>::infinity();
    long double best = std::log1p(PROFIT_EPS);
    ExchangeCycle winner;
    std::vector<long double> previous(n), next(n);
    std::vector<int> parent((maxSteps + 1) * n, -1);
    std::vector<std::vector<Transition>> outgoing(n);
    int lastRoot = -1;
    for (std::size_t id = 0; id < graph.edges.size(); ++id) {
        const auto& edge = graph.edges[id];
        outgoing[edge.from].push_back({plan.gain[id], edge.to, static_cast<int>(id)});
        // 盈利回程至少有一条净倍率超过 1 的边。按最小编号去重时，起点不大于其任一端点。
        if (plan.gain[id] > 0) lastRoot = std::max(lastRoot, std::min(edge.from, edge.to));
    }

    const int first = start < 0 ? 0 : start;
    const int last = start < 0 || lastRoot < 0 ? lastRoot : start;
    std::vector<int> active;
    active.reserve(n);
    for (int source = first; source <= last; ++source) {
        // 全起点的闭合游走可从最小编号重新开始，乘积不变。指定起点时允许经过更小的编号。
        const int floor = start < 0 ? source : 0;
        const auto back = returnDistances(plan, source, floor);
        std::fill(previous.begin(), previous.end(), unreachable);
        previous[source] = 0;
        active.assign(1, source);
        int bestLayer = 0;
        for (int layer = 1; layer <= maxSteps && !active.empty(); ++layer) {
            // previous[v] 表示至多 layer-1 步的最高得分。旧解未变的顶点已在更早层扩展过，
            // 重走同一后缀不会更优，且可用步数更少，因而只扩展上一层严格改进的顶点。
            next = previous;
            int* row = parent.data() + layer * n;
            const int remaining = std::min(n, maxSteps - layer);  // 不可达的 back 值为 n+1。
            for (int from : active) {
                const long double prefix = previous[from];
                for (const auto& edge : outgoing[from]) {
                    if (back[edge.to] > remaining) continue;
                    const long double score = prefix + edge.gain;
                    if (score > next[edge.to]) {
                        next[edge.to] = score;
                        row[edge.to] = edge.id;
                    }
                }
            }
            active.clear();
            for (int v = floor; v < n; ++v)
                if (next[v] > previous[v]) active.push_back(v);
            if (next[source] > best) {
                best = next[source];
                bestLayer = layer;
            }
            previous.swap(next);
        }
        if (bestLayer) {
            // 写入的前驱来自 active，故必有恰好 layer-1 步的有效路径，无需填充停留边。
            winner.edgeIds.resize(bestLayer);
            int vertex = source;
            for (int layer = bestLayer; layer > 0; --layer) {
                const int id = parent[layer * n + vertex];
                winner.edgeIds[layer - 1] = id;
                vertex = graph.edges[id].from;
            }
        }
    }
    ArbitrageReport result;
    if (!winner.edgeIds.empty()) {
        const Status status = evaluateVerifiedCycle(plan.net, winner, amount, result);
        if (status != Status::Ok) return status;
    }
    if (diagnostics) {
        DagDiagnostics info;
        if (winner.edgeIds.empty()) {
            // 不能复用盈利剪枝后的起点集合。即便全图报价都小于 1，仍可能有回程。
            int shortest = n + 1;
            for (int root = first; root <= (start < 0 ? n - 1 : start) && shortest > 1; ++root) {
                if (outgoing[root].empty() || plan.incoming[root].empty()) continue;
                const auto back = returnDistances(plan, root, 0);
                for (const auto& edge : outgoing[root])
                    shortest = std::min(shortest, 1 + back[edge.to]);
            }
            info.minimumSteps = shortest <= n ? shortest : 0;
            if (feePercent > 0 && shortest <= n && shortest <= maxSteps) {
                // 同本金、起点、步数复算一次；省略诊断参数以免递归诊断。
                ExchangeCycle raw;
                ArbitrageReport rawReport;
                const Status status = solveLayeredDag(graph, start, maxSteps, 0, amount, raw, rawReport);
                info.comparisonFailed = status != Status::Ok;
                info.feeBlocked = status == Status::Ok && !raw.edgeIds.empty();
            }
        }
        *diagnostics = info;
    }
    cycle = std::move(winner);
    report = std::move(result);
    return Status::Ok;
}
