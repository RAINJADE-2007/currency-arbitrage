#include "solver_internal.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <utility>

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
            path.edgeIds.push_back(id);
            if (to == root) {
                consider(gain + plan.gain[id]);
            } else {
                used[to] = true;
                visit(root, to, gain + plan.gain[id]);
                used[to] = false;
            }
            path.edgeIds.pop_back();
            if (output.truncated || status != Status::Ok) return;
        }
    };
    for (int root = start < 0 ? 0 : start; root < (start < 0 ? n : start + 1); ++root) {
        back = returnDistances(plan, root, start < 0 ? root : 0);
        used[root] = true;
        visit(root, root, 0);
        if (status != Status::Ok) return status;
        used[root] = false;
        if (output.truncated) break;
    }
    result = std::move(output);
    return Status::Ok;
}
