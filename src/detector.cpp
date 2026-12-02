#include "arbitrage.h"

#include <cmath>
#include <utility>

Status buildLogWeights(const ExchangeGraph& graph, std::vector<long double>& weights) {
    const Status status = validateGraph(graph);
    if (status != Status::Ok) return status;
    std::vector<long double> next;
    next.reserve(graph.edges.size());
    for (const auto& edge : graph.edges) {
        const long double weight = -std::log(edge.rate);
        if (!std::isfinite(weight)) return Status::NumericError;
        next.push_back(weight);
    }
    weights.swap(next);
    return Status::Ok;
}

Status detectArbitrage(const ExchangeGraph& graph, DetectionResult& result) {
    std::vector<long double> weights;
    const Status status = buildLogWeights(graph, weights);
    if (status != Status::Ok) return status;
    const int n = static_cast<int>(graph.currencies.size());
    if (!n) return Status::EmptyGraph;

    // 全零初值等价于从超级源点出发，可覆盖不连通的币种分量。
    std::vector<long double> distance(n, 0);
    DetectionResult next;
    next.predecessorEdge.assign(n, -1);
    for (int pass = 1; pass <= n; ++pass) {
        int last = -1;
        for (std::size_t id = 0; id < graph.edges.size(); ++id) {
            const auto& edge = graph.edges[id];
            const long double candidate = distance[edge.from] + weights[id];
            if (!std::isfinite(candidate)) return Status::NumericError;
            if (candidate < distance[edge.to] - RELAX_EPS) {
                distance[edge.to] = candidate;
                next.predecessorEdge[edge.to] = static_cast<int>(id);
                last = edge.to;
            }
        }
        if (last == -1) break;
        if (pass == n) {
            next.hasCandidate = true;
            next.witnessVertex = last;
        }
    }
    result = std::move(next);
    return Status::Ok;
}
