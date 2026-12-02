#include "arbitrage.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

// 每层使用相同的报价边。只从上一层读、向下一层写，层号即拓扑序。
Status solveLayeredDag(const ExchangeGraph& graph, int start, int maxSteps,
                       long double feePercent, long double amount,
                       ExchangeCycle& cycle, ArbitrageReport& report) {
    const Status valid = validateGraph(graph);
    if (valid != Status::Ok) return valid;
    const int n = static_cast<int>(graph.currencies.size());
    if (!n) return Status::EmptyGraph;
    if (start < -1 || start >= n || maxSteps < 1 || maxSteps > MAX_CURRENCIES
        || !std::isfinite(feePercent) || feePercent < 0 || feePercent >= 100
        || !std::isfinite(amount) || amount <= 0) return Status::InvalidInput;

    ExchangeGraph net = graph;
    const long double retained = (100.0L - feePercent) / 100.0L;
    std::vector<long double> gain;
    for (auto& edge : net.edges) {
        edge.rate *= retained;
        if (edge.rate <= 0) return Status::NumericError;
        gain.push_back(std::log(edge.rate));
    }

    const long double unreachable = -std::numeric_limits<long double>::infinity();
    long double best = std::log1p(PROFIT_EPS);
    ExchangeCycle winner;
    const int first = start < 0 ? 0 : start;
    const int end = start < 0 ? n : start + 1;
    for (int source = first; source < end; ++source) {
        std::vector<long double> previous(n, unreachable), next(n);
        std::vector<std::vector<int>> parent(maxSteps + 1, std::vector<int>(n, -1));
        previous[source] = 0;
        int bestLayer = 0;
        for (int layer = 1; layer <= maxSteps; ++layer) {
            std::fill(next.begin(), next.end(), unreachable);
            bool reachable = false;
            for (std::size_t id = 0; id < net.edges.size(); ++id) {
                const auto& edge = net.edges[id];
                if (previous[edge.from] == unreachable) continue;
                const long double score = previous[edge.from] + gain[id];
                if (score > next[edge.to]) {
                    next[edge.to] = score;
                    parent[layer][edge.to] = static_cast<int>(id);
                    reachable = true;
                }
            }
            if (!reachable) break;
            if (next[source] > best) {
                best = next[source];
                bestLayer = layer;
            }
            previous.swap(next);
        }
        if (bestLayer) {
            winner.edgeIds.resize(bestLayer);
            int vertex = source;
            for (int layer = bestLayer; layer > 0; --layer) {
                const int id = parent[layer][vertex];
                winner.edgeIds[layer - 1] = id;
                vertex = net.edges[id].from;
            }
        }
    }
    ArbitrageReport result;
    if (!winner.edgeIds.empty()) {
        const Status status = evaluateCycle(net, winner, amount, result);
        if (status != Status::Ok) return status;
    }
    cycle = std::move(winner);
    report = std::move(result);
    return Status::Ok;
}
