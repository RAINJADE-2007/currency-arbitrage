#include "solver_internal.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <utility>

namespace {
// upper[k][v] 是从 v 至多 k 步回到 root 的对数收益上界。
// 放宽中间顶点不能重复的限制，只保留简单环一定满足的条件：
// 回到起点即结束、中途不走自环、全起点检索不经过更小编号。
// 因而即使这个乐观估计也亏损时，可以整支跳过。
std::vector<long double> returnBounds(const ExchangeGraph& graph,
        const std::vector<long double>& gains, int root, int floor, int limit) {
    const int n = static_cast<int>(graph.currencies.size());
    const long double none = -std::numeric_limits<long double>::infinity();
    std::vector<long double> upper(limit * n, none);
    upper[root] = 0;
    for (int k = 1; k < limit; ++k) {
        const long double* prev = upper.data() + (k - 1) * n;
        long double* row = upper.data() + k * n;
        std::copy(prev, prev + n, row);
        bool changed = false;
        for (std::size_t id = 0; id < graph.edges.size(); ++id) {
            const auto& edge = graph.edges[id];
            if (edge.from < floor || edge.from == root || edge.from == edge.to
                || prev[edge.to] == none) continue;
            const long double candidate = gains[id] + prev[edge.to];
            if (candidate > row[edge.from]) {
                row[edge.from] = candidate;
                changed = true;
            }
        }
        if (!changed) {
            for (int i = k + 1; i < limit; ++i)
                std::copy(row, row + n, upper.data() + i * n);
            break;
        }
    }
    return upper;
}
}

Status searchSimpleCycles(const ExchangeGraph& graph, int start, int maxSteps,
                          long double feePercent, long double amount,
                          RouteSearchResult& result) {
    using namespace arbitrage_detail;
    PreparedGraph plan;
    Status status = prepare(graph, start, maxSteps, feePercent, amount, plan);
    if (status != Status::Ok) return status;
    const int n = static_cast<int>(graph.currencies.size());
    const int limit = std::min(maxSteps, n);
    const long double threshold = std::log1p(PROFIT_EPS);
    std::vector<std::vector<int>> adjacent(n);
    for (std::size_t i = 0; i < graph.edges.size(); ++i)
        adjacent[graph.edges[i].from].push_back(static_cast<int>(i));

    RouteSearchResult output;
    auto& routes = output.routes;
    routes.reserve(MAX_DISPLAY_ROUTES + 1);
    ExchangeCycle path;
    path.edgeIds.reserve(limit);
    std::vector<bool> used(n);
    std::vector<int> back;
    std::vector<long double> upper;
    // 两段加法顺序不同，给浮点累计误差留出余量，临界候选仍交给原复核逻辑。
    long double largest = 1;
    for (long double gain : plan.gain) largest = std::max(largest, std::abs(gain));
    const long double margin = 8 * std::numeric_limits<long double>::epsilon() * limit * limit * largest;
    const auto consider = [&](long double score) {
        if (score <= threshold) return;
        ++output.found;
        if (routes.size() == MAX_DISPLAY_ROUTES && score <= routes.back().report.logGain) return;
        SimpleRoute route;
        status = evaluateVerifiedCycle(plan.net, path, amount, route.report);
        if (status == Status::NumericError) {
            ++output.numericSkipped;
            status = Status::Ok;
            return;
        }
        if (status != Status::Ok) return;
        route.cycle = path;
        // 同分放在已有条目之后，保证固定输入的排名稳定。
        const auto pos = std::upper_bound(routes.begin(), routes.end(), score,
            [](long double value, const SimpleRoute& other) { return value > other.report.logGain; });
        routes.insert(pos, std::move(route));
        if (routes.size() > MAX_DISPLAY_ROUTES) routes.pop_back();
    };

    std::function<void(int, int, long double)> visit = [&](int root, int vertex, long double gain) {
        for (const int id : adjacent[vertex]) {
            if (output.scanned == MAX_ROUTE_SCANS) {
                output.truncated = true;
                return;
            }
            ++output.scanned;
            const int to = graph.edges[id].to;
            const int depth = static_cast<int>(path.edgeIds.size()) + 1;
            // 回程最短步数是不考虑已访问点的下界，不会剪掉合法简单环。
            if (to != root && (used[to] || depth + back[to] > limit)) continue;
            const long double next = gain + plan.gain[id];
            if (to != root && !upper.empty()
                && next + upper[(limit - depth) * n + to] < threshold - margin) continue;
            path.edgeIds.push_back(id);
            if (to == root) {
                consider(next);
            } else {
                used[to] = true;
                visit(root, to, next);
                used[to] = false;
            }
            path.edgeIds.pop_back();
            if (output.truncated || status != Status::Ok) return;
        }
    };
    for (int root = start < 0 ? 0 : start; root < (start < 0 ? n : start + 1); ++root) {
        const int floor = start < 0 ? root : 0;
        back = returnDistances(plan, root, floor);
        if (limit >= 3 && graph.edges.size() > graph.currencies.size())
            upper = returnBounds(graph, plan.gain, root, floor, limit);
        used[root] = true;
        visit(root, root, 0);
        if (status != Status::Ok) return status;
        used[root] = false;
        if (output.truncated) break;
    }
    result = std::move(output);
    return Status::Ok;
}
