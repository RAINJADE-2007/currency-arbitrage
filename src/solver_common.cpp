#include "solver_internal.h"

#include <cmath>
#include <queue>

namespace arbitrage_detail {
Status prepare(const ExchangeGraph& graph, int start, int maxSteps,
               long double feePercent, long double amount, PreparedGraph& prepared) {
    const Status valid = validateGraph(graph);
    if (valid != Status::Ok) return valid;
    const int n = static_cast<int>(graph.currencies.size());
    if (n == 0) return Status::EmptyGraph;
    if (start < -1 || start >= n || maxSteps < 1 || maxSteps > MAX_CURRENCIES
        || !std::isfinite(feePercent) || feePercent < 0 || feePercent >= 100
        || !std::isfinite(amount) || amount <= 0) return Status::InvalidInput;

    prepared.net = graph;
    prepared.gain.resize(graph.edges.size());
    prepared.incoming.assign(n, {});
    const long double retained = (100.0L - feePercent) / 100.0L;
    for (std::size_t id = 0; id < graph.edges.size(); ++id) {
        ExchangeEdge& edge = prepared.net.edges[id];
        edge.rate *= retained;
        if (!std::isfinite(edge.rate) || edge.rate <= 0) return Status::NumericError;
        prepared.gain[id] = std::log(edge.rate);
        prepared.incoming[edge.to].push_back(edge.from);
    }
    return Status::Ok;
}

std::vector<int> returnDistances(const PreparedGraph& prepared, int source, int floor) {
    const int n = static_cast<int>(prepared.net.currencies.size());
    std::vector<int> distance(n, n + 1);
    std::queue<int> pending;
    distance[source] = 0;
    pending.push(source);
    while (!pending.empty()) {
        const int v = pending.front();
        pending.pop();
        for (const int u : prepared.incoming[v]) {
            if (u < floor || distance[u] <= n) continue;
            distance[u] = distance[v] + 1;
            pending.push(u);
        }
    }
    return distance;
}
}
