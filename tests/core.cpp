#include "arbitrage.h"

#include <algorithm>
#include <cmath>
#include <random>
#include <iostream>
#include <limits>
#include <sstream>
#include <stdexcept>

// 使用显式检查，Release 下定义 NDEBUG 时也不会跳过测试。
namespace {
int checks = 0;
void check(bool condition, const char* label) {
    if (!condition) throw std::runtime_error(label);
    ++checks;
}
bool close(long double x, long double y) { return std::abs(x - y) < 1e-8L; }
Status parse(const std::string& text, ExchangeGraph& graph) {
    std::istringstream input(text);
    return parseGraph(input, graph);
}

void graphCases() {
    ExchangeGraph graph;
    const std::string sample = "2 2\r\n元 美元\r\n元 美元 0.15\r\n美元 元 7";
    check(parse("\xef\xbb\xbf" + sample, graph) == Status::Ok, "BOM + CRLF + UTF8");
    check(graph.index.at("元") == 0 && graph.edges.size() == 2, "indices");
    check(addCurrency(graph, "元") == Status::DuplicateCurrency, "duplicate name");
    check(setExchangeRate(graph, "元", "美元", 0.16L) == Status::Ok
        && graph.edges.size() == 2 && graph.edges[1].rate == 7, "update only one direction");
    int id = 77;
    check(findCurrency(graph, "missing", id) == Status::NotFound && id == 77, "unchanged output on miss");
    const auto original = graph;
    for (const std::string& text : std::vector<std::string>{
            "1 1 A A B 2", "1 2 A A A 1 A A 2", "1 1 A A A 0", "1 1 A A A 1.2foo",
            "2 0 A A", "2 0 A", "0 0 extra", "1 0 A　B", "1 0 A\xc2\xa0", "1 0 \xc0\xaf",
            "1 0 \xed\xa0\x80", "1 0 \xf0\x80\x80\x80", "1 0 \xe4\xb8", "1 0 \xf4\x90\x80\x80",
            std::string("1 0 A\0B", 7), "1 1 A A A 1e999999", "1 1 A A A nan",
            "10000000000000000000000000 1", "101 0", "0 10001", "1 0 \xef\xbb\xbf"}) {
        check(parse(text, graph) != Status::Ok && graph.index == original.index
            && graph.currencies == original.currencies && graph.edges.size() == 2
            && graph.edges[0].rate == 0.16L, "bad import changed graph");
    }
    check(addCurrency(graph, "💱") == Status::Ok, "four byte code point");
    graph.index["元"] = 1;
    check(validateGraph(graph) == Status::InvalidInput, "bad index");
    graph = original;
    graph.edges.front().from = -1;
    check(validateGraph(graph) == Status::InvalidInput, "invalid endpoint");
    graph = original;
    graph.edges.push_back(graph.edges[0]);
    check(validateGraph(graph) == Status::DuplicateRate, "duplicate edge");
    graph = ExchangeGraph{};
    for (int i = 0; i < MAX_CURRENCIES; ++i) addCurrency(graph, "C" + std::to_string(i));
    for (int i = 0; i < MAX_CURRENCIES; ++i) for (int j = 0; j < MAX_CURRENCIES; ++j) {
        ExchangeEdge edge;
        edge.from = i;
        edge.to = j;
        edge.rate = 1;
        graph.edges.push_back(edge);
    }
    check(validateGraph(graph) == Status::Ok, "all 10000 directed pairs");
    graph.edges.back() = graph.edges.front();
    check(validateGraph(graph) == Status::DuplicateRate, "last pair duplicate");
}

void algorithmCases() {
    ExchangeGraph graph;
    check(parse("4 4 LOW MID HIGH OUT HIGH LOW 0.7 LOW MID 9.5 MID HIGH 0.16 HIGH OUT 88", graph)
          == Status::Ok, "directed graph with dead end");
    ExchangeCycle cycle;
    ArbitrageReport report;
    RouteSearchResult routes;
    check(solveLayeredDag(graph, 2, 3, 0, 100, cycle, report) == Status::Ok
          && report.steps.size() == 3 && report.steps.front().from == 2
          && close(report.finalAmount, 106.4L), "fixed higher start cannot be pruned");
    check(solveLayeredDag(graph, -1, 6, 0, 100, cycle, report) == Status::Ok
          && report.steps.size() == 6 && close(report.finalAmount, 113.2096L), "two laps");
    const auto before = cycle.edgeIds;
    check(solveLayeredDag(graph, 0, 1, 100, 100, cycle, report) == Status::InvalidInput
          && cycle.edgeIds == before && close(report.finalAmount, 113.2096L), "failure preserves DP outputs");
    check(solveLayeredDag(graph, 2, 3, 5, 100, cycle, report) == Status::Ok
          && cycle.edgeIds.empty() && report.steps.empty(), "fee removes profitable return");
    check(solveLayeredDag(graph, 3, 100, 0, 100, cycle, report) == Status::Ok
          && cycle.edgeIds.empty(), "no return to specified vertex");
    check(searchSimpleCycles(graph, -1, 6, 0, 100, routes) == Status::Ok
          && routes.routes.size() == 1 && !routes.truncated && routes.found == 1, "rotation deduplication");
    check(searchSimpleCycles(graph, 2, 6, 0, 100, routes) == Status::Ok
          && routes.routes.size() == 1 && routes.routes[0].report.steps.front().from == 2, "simple fixed root");
    check(searchSimpleCycles(graph, 4, 6, 0, 100, routes) == Status::InvalidInput
          && routes.routes.size() == 1 && routes.found == 1, "failure preserves search output");
    DetectionResult detection;
    check(detectArbitrage(graph, detection) == Status::Ok && detection.hasCandidate, "negative cycle");
    check(recoverCycle(graph, detection, cycle) == Status::Ok && cycle.edgeIds.size() == 3, "downstream witness");
    check(evaluateCycle(graph, cycle, 100, report) == Status::Ok && close(report.finalAmount, 106.4L),
          "recovered amount");
    cycle.edgeIds.push_back(3);
    check(evaluateCycle(graph, cycle, 1, report) == Status::InvalidCycle
          && close(report.finalAmount, 106.4L), "invalid cycle preserves report");
    check(parse("1 1 A A A 1.00000000001", graph) == Status::Ok, "near-threshold fixture");
    check(detectArbitrage(graph, detection) == Status::Ok && detection.hasCandidate
          && recoverCycle(graph, detection, cycle) == Status::Ok
          && evaluateCycle(graph, cycle, 1, report) == Status::BelowProfitThreshold, "candidate versus threshold");
    check(solveLayeredDag(graph, 0, 1, 0, 100, cycle, report) == Status::Ok && cycle.edgeIds.empty(),
          "single subthreshold edge");
    check(solveLayeredDag(graph, 0, 20, 0, 100, cycle, report) == Status::Ok && cycle.edgeIds.size() == 20,
          "repetition can cross threshold");
    check(parse("1 1 A A A 2", graph) == Status::Ok, "overflow fixture");
    const auto huge = std::numeric_limits<long double>::max();
    check(searchSimpleCycles(graph, -1, 1, 0, huge, routes) == Status::Ok
          && routes.numericSkipped == 1 && routes.found == 1 && routes.routes.empty(), "numeric skip");
    check(solveLayeredDag(graph, 0, 1, 0, huge, cycle, report) == Status::NumericError,
          "amount overflow has a distinct status");
    check(parse("4 6 A B C D A B 1 B A 1.1 A C 1 C A 1.1 A D 1 D A 1.1", graph) == Status::Ok,
          "tie fixture");
    check(searchSimpleCycles(graph, 0, 2, 0, 100, routes) == Status::Ok && routes.found == 3
          && routes.routes[0].cycle.edgeIds[0] == 0 && routes.routes[1].cycle.edgeIds[0] == 2
          && routes.routes[2].cycle.edgeIds[0] == 4, "stable ties");
    check(parse("5 5 A B C D E A B 1 B C 1 C D 1 D E 2 E E 1.1", graph) == Status::Ok
          && searchSimpleCycles(graph, -1, 5, 0, 100, routes) == Status::Ok
          && routes.found == 1 && routes.scanned == 5, "reverse reachability prunes dead branches");
}
// 独立基准逐层计算「恰好 k 步」的最大乘积。它不取对数、不剪枝、每轮扫描全部边，
// 用于交叉验证滚动前沿、回程下界和全起点旋转去重的组合，尤其是 K 远大于 n 的情况。
long double exactLayers(const ExchangeGraph& graph, int start, int limit, long double fee) {
    const int n = static_cast<int>(graph.currencies.size());
    long double best = 0;
    for (int root = 0; root < n; ++root) {
        if (start >= 0 && root != start) continue;
        std::vector<long double> current(n);
        current[root] = 1;
        for (int k = 1; k <= limit; ++k) {
            std::vector<long double> next(n);
            for (const auto& e : graph.edges) {
                const long double product = current[e.from] * e.rate * (1 - fee / 100);
                next[e.to] = std::max(next[e.to], product);
            }
            best = std::max(best, next[root]);
            current.swap(next);
        }
    }
    return best;
}

void compareLayers() {
    std::mt19937 rng(20261216);
    const long double rates[] = {0.75L, 0.82L, 0.98L, 1.0L, 1.03L, 1.09L, 1.25L};
    const long double fees[] = {0, 0.1L, 2.5L, 9, 99.9L};
    for (int trial = 0; trial < 2000; ++trial) {
        ExchangeGraph graph;
        const int n = 1 + rng() % 10;
        const unsigned density = rng() % 101;
        for (int i = 0; i < n; ++i) addCurrency(graph, "C" + std::to_string(i));
        for (int i = 0; i < n; ++i) for (int j = 0; j < n; ++j) {
            if (rng() % 100 < density) {
                ExchangeEdge edge;
                edge.from = i;
                edge.to = j;
                edge.rate = rates[rng() % 7];
                graph.edges.push_back(edge);
            }
        }
        const int start = trial % 2 ? static_cast<int>(rng() % n) : -1;
        const int limit = trial % 4 ? 1 + rng() % 15 : 100;
        const long double fee = fees[rng() % 5];
        const long double best = exactLayers(graph, start, limit, fee);
        ExchangeCycle cycle;
        ArbitrageReport report;
        const Status status = solveLayeredDag(graph, start, limit, fee, 100, cycle, report);
        bool match = status == Status::Ok && (best > 1 + PROFIT_EPS) == !cycle.edgeIds.empty()
            && cycle.edgeIds.size() <= static_cast<std::size_t>(limit)
            && report.steps.size() == cycle.edgeIds.size();
        if (match && !cycle.edgeIds.empty()) {
            const int root = report.steps.front().from;
            int at = root;
            long double cash = 100;
            for (const int id : cycle.edgeIds) {
                const auto& edge = graph.edges.at(id);
                match = match && at == edge.from;
                at = edge.to;
                cash *= edge.rate * (1 - fee / 100);
            }
            match = match && at == root && (start < 0 || root == start)
                && std::abs(cash / (100 * best) - 1) < 1e-9L
                && std::abs(report.finalAmount / cash - 1) < 1e-9L;
        }
        if (!match) throw std::runtime_error("layer comparison failed at trial " + std::to_string(trial));
        ++checks;
    }
}
}

int main() {
    try {
        graphCases();
        algorithmCases();
        compareLayers();
        std::cout << "Core checks passed: " << checks << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Core check failed: " << error.what() << '\n';
        return 1;
    }
}
