#include "arbitrage.h"

#include <bitset>
#include <cmath>
#include <cstdint>
#include <unordered_set>

namespace {
// 文件、控制台和浏览器使用相同的 UTF-8 币种名，不允许控制符、空白或坏编码。
bool validName(const std::string& name) {
    if (name.empty()) return false;
    for (std::size_t i = 0; i < name.size();) {
        const unsigned char lead = static_cast<unsigned char>(name[i++]);
        std::uint32_t cp = lead;
        unsigned tail = 0;
        if (lead >= 0x80) {
            if (lead < 0xc2 || lead > 0xf4) return false;
            tail = lead <= 0xdf ? 1 : lead <= 0xef ? 2 : 3;
            cp = lead & (0x7f >> (tail + 1));
            if (name.size() - i < tail) return false;
            for (unsigned j = 0; j < tail; ++j) {
                const unsigned char byte = static_cast<unsigned char>(name[i++]);
                if ((byte & 0xc0) != 0x80) return false;
                cp = (cp << 6) | (byte & 0x3f);
            }
            if ((tail == 2 && cp < 0x800) || (tail == 3 && cp < 0x10000)
                || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) return false;
        }
        if (cp <= 0x20 || (cp >= 0x7f && cp <= 0xa0) || cp == 0x1680
            || (cp >= 0x2000 && cp <= 0x200a) || cp == 0x2028 || cp == 0x2029
            || cp == 0x202f || cp == 0x205f || cp == 0x3000 || cp == 0xfeff) return false;
    }
    return true;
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
    // 上限 100×100，位图约 1.25 KiB，查重无需逐边堆分配或树查找。
    std::bitset<MAX_CURRENCIES * MAX_CURRENCIES> pairs;
    for (const auto& edge : graph.edges) {
        if (edge.from < 0 || edge.from >= n || edge.to < 0 || edge.to >= n
            || !std::isfinite(edge.rate) || edge.rate <= 0) return Status::InvalidInput;
        const auto slot = static_cast<std::size_t>(edge.from * n + edge.to);
        if (pairs.test(slot)) return Status::DuplicateRate;
        pairs.set(slot);
    }
    return Status::Ok;
}
