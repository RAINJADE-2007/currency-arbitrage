#include "solver_internal.h"

#include <algorithm>
#include <cmath>
#include <utility>

Status recoverCycle(const ExchangeGraph& graph, const DetectionResult& detection,
                    ExchangeCycle& cycle) {
    const Status status = validateGraph(graph);
    if (status != Status::Ok) return status;
    const int n = static_cast<int>(graph.currencies.size());
    int vertex = detection.witnessVertex;
    if (!detection.hasCandidate || detection.predecessorEdge.size() != graph.currencies.size()
        || vertex < 0 || vertex >= n) return Status::InvalidCycle;

    auto backtrack = [&]() -> int {
        const int id = detection.predecessorEdge[vertex];
        if (id < 0 || id >= static_cast<int>(graph.edges.size())) return -1;
        const auto& edge = graph.edges[id];
        if (edge.to != vertex) return -1;
        vertex = edge.from;
        return id;
    };
    // 见证顶点可能在环的下游；倒追 n 步后才开始记录闭环。
    for (int i = 0; i < n; ++i)
        if (backtrack() < 0) return Status::InvalidCycle;
    const int start = vertex;
    std::vector<int> edges;
    do {
        if (edges.size() >= graph.currencies.size()) return Status::InvalidCycle;
        const int id = backtrack();
        if (id < 0) return Status::InvalidCycle;
        edges.push_back(id);
    } while (vertex != start);
    std::reverse(edges.begin(), edges.end());
    cycle.edgeIds.swap(edges);
    return Status::Ok;
}

Status evaluateCycle(const ExchangeGraph& graph, const ExchangeCycle& cycle,
                     long double initialAmount, ArbitrageReport& report) {
    const Status status = validateGraph(graph);
    if (status != Status::Ok) return status;
    return arbitrage_detail::evaluateVerifiedCycle(graph, cycle, initialAmount, report);
}

Status arbitrage_detail::evaluateVerifiedCycle(const ExchangeGraph& graph, const ExchangeCycle& cycle,
                                               long double initialAmount, ArbitrageReport& report) {
    if (!std::isfinite(initialAmount) || initialAmount <= 0) return Status::InvalidInput;
    if (cycle.edgeIds.empty()) return Status::InvalidCycle;

    ArbitrageReport next;
    next.steps.reserve(cycle.edgeIds.size());
    int start = -1;
    int vertex = -1;
    for (int id : cycle.edgeIds) {
        if (id < 0 || id >= static_cast<int>(graph.edges.size())) return Status::InvalidCycle;
        const auto& edge = graph.edges[id];
        if (start == -1) start = edge.from;
        else if (edge.from != vertex) return Status::InvalidCycle;
        vertex = edge.to;
        next.logGain += std::log(edge.rate);
    }
    if (vertex != start) return Status::InvalidCycle;
    if (!std::isfinite(next.logGain)) return Status::NumericError;
    if (next.logGain <= std::log1p(PROFIT_EPS)) return Status::BelowProfitThreshold;

    next.initialAmount = initialAmount;
    long double amount = initialAmount;
    for (int id : cycle.edgeIds) {
        const auto& edge = graph.edges[id];
        ConversionStep step;
        step.from = edge.from;
        step.to = edge.to;
        step.rate = edge.rate;
        step.before = amount;
        amount *= edge.rate;
        if (!std::isfinite(amount) || amount <= 0) return Status::NumericError;
        step.after = amount;
        next.steps.push_back(step);
    }
    next.finalAmount = amount;
    next.profit = amount - initialAmount;
    next.profitRate = next.profit / initialAmount;
    if (!(next.profit > 0) || !std::isfinite(next.profitRate)
        || !std::isfinite(next.profitRate * 100.0L)) return Status::NumericError;
    report = std::move(next);
    return Status::Ok;
}
