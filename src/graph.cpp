#include "arbitrage.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <set>
#include <unordered_set>

namespace {
bool validName(const std::string& name) {
    return !name.empty() && std::none_of(name.begin(), name.end(),
        [](unsigned char ch) { return std::isspace(ch) != 0; });
}
}

Status findCurrency(const ExchangeGraph& graph, const std::string& name, int& id) {
    if (!validName(name)) return Status::InvalidInput;
    const auto found = graph.index.find(name);
    if (found == graph.index.end()) return Status::NotFound;
    id = found->second;
    return Status::Ok;
}

Status addCurrency(ExchangeGraph& graph, const std::string& name) {
    if (!validName(name)) return Status::InvalidInput;
    if (graph.index.count(name)) return Status::DuplicateCurrency;
    if (graph.currencies.size() >= MAX_CURRENCIES) return Status::CapacityExceeded;
    const int id = static_cast<int>(graph.currencies.size());
    graph.currencies.push_back(name);
    try {
        graph.index.emplace(graph.currencies.back(), id);
    } catch (...) {
        graph.currencies.pop_back();
        throw;
    }
    return Status::Ok;
}

Status setExchangeRate(ExchangeGraph& graph, const std::string& from,
                       const std::string& to, long double rate) {
    if (!validName(from) || !validName(to) || !std::isfinite(rate) || rate <= 0)
        return Status::InvalidInput;
    const auto source = graph.index.find(from);
    const auto target = graph.index.find(to);
    if (source == graph.index.end() || target == graph.index.end()) return Status::NotFound;
    for (auto& edge : graph.edges) {
        if (edge.from == source->second && edge.to == target->second) {
            edge.rate = rate;
            return Status::Ok;
        }
    }
    if (graph.edges.size() >= MAX_RATES) return Status::CapacityExceeded;
    ExchangeEdge edge;
    edge.from = source->second;
    edge.to = target->second;
    edge.rate = rate;
    graph.edges.push_back(edge);
    return Status::Ok;
}

Status validateGraph(const ExchangeGraph& graph) {
    if (graph.currencies.size() > MAX_CURRENCIES || graph.edges.size() > MAX_RATES)
        return Status::CapacityExceeded;
    std::unordered_set<std::string> names;
    for (const auto& name : graph.currencies) {
        if (!validName(name)) return Status::InvalidInput;
        if (!names.insert(name).second) return Status::DuplicateCurrency;
    }
    if (graph.index.size() != names.size()) return Status::InvalidInput;
    const int n = static_cast<int>(names.size());
    for (int id = 0; id < n; ++id) {
        const auto found = graph.index.find(graph.currencies[id]);
        if (found == graph.index.end() || found->second != id) return Status::InvalidInput;
    }
    std::set<std::pair<int, int>> pairs;
    for (const auto& edge : graph.edges) {
        if (edge.from < 0 || edge.from >= n || edge.to < 0 || edge.to >= n
            || !std::isfinite(edge.rate) || edge.rate <= 0) return Status::InvalidInput;
        if (!pairs.emplace(edge.from, edge.to).second) return Status::DuplicateRate;
    }
    return Status::Ok;
}
