#include "arbitrage.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <random>
#include <set>
#include <stdexcept>
#include <string>
#include <utility>

using Clock = std::chrono::steady_clock;
volatile long double checksum = 0;

struct Case { std::string series; int n; double density; int steps; };

ExchangeGraph generate(int n, double density, unsigned seed, bool profitable) {
    ExchangeGraph graph;
    for (int i = 0; i < n; ++i) {
        const std::string name = "C" + std::to_string(i);
        graph.index.emplace(name, i);
        graph.currencies.push_back(name);
    }
    std::set<std::pair<int, int>> pairs;
    for (int i = 0; i < n; ++i) pairs.emplace(i, (i + 1) % n);
    pairs.emplace(1, 0); // Together with 0 -> 1, guarantees a two-edge return path.
    std::vector<std::pair<int, int>> extra;
    for (int i = 0; i < n; ++i)
        for (int j = 0; j < n; ++j)
            if (i != j && !pairs.count({i, j})) extra.emplace_back(i, j);
    std::mt19937 rng(seed);
    // Explicit Fisher-Yates: fixed mt19937 output and modulo rule are reproducible.
    for (std::size_t i = extra.size(); i > 1; --i) std::swap(extra[i - 1], extra[rng() % i]);
    const int target = std::max(static_cast<int>(pairs.size()), static_cast<int>(std::round(density * n * (n - 1))));
    for (int i = 0; static_cast<int>(pairs.size()) < target; ++i) pairs.insert(extra[i]);
    for (const auto& pair : pairs) {
        ExchangeEdge edge;
        edge.from = pair.first;
        edge.to = pair.second;
        edge.rate = profitable && edge.from == 0 && edge.to == 1 ? 1.01L : 1.0L;
        graph.edges.push_back(edge);
    }
    if (validateGraph(graph) != Status::Ok) throw std::runtime_error("Generated graph is invalid");
    return graph;
}

bool solve(const ExchangeGraph& graph, const std::string& algorithm, int steps) {
    ExchangeCycle cycle;
    ArbitrageReport report;
    Status status;
    if (algorithm == "bf_pipeline") {
        DetectionResult detection;
        status = detectArbitrage(graph, detection);
        if (status != Status::Ok) throw std::runtime_error("BF detection failed");
        if (!detection.hasCandidate) return false;
        status = recoverCycle(graph, detection, cycle);
        if (status != Status::Ok) throw std::runtime_error("BF recovery failed");
        status = evaluateCycle(graph, cycle, 100, report);
    } else {
        status = solveLayeredDag(graph, algorithm == "dag_all" ? -1 : 0, steps, 0, 100, cycle, report);
    }
    if (status != Status::Ok) throw std::runtime_error("Solve or evaluation failed");
    checksum += report.finalAmount + cycle.edgeIds.size();
    return !cycle.edgeIds.empty();
}

double measure(const ExchangeGraph& graph, const std::string& algorithm, int steps, int iterations, bool expected) {
    const auto begin = Clock::now();
    for (int i = 0; i < iterations; ++i)
        if (solve(graph, algorithm, steps) != expected) throw std::runtime_error("Incorrect opportunity classification");
    return std::chrono::duration<double, std::micro>(Clock::now() - begin).count() / iterations;
}

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::runtime_error("Usage: performance raw.csv");
        std::ofstream output(argv[1]);
        if (!output) throw std::runtime_error("Cannot write raw CSV");
        output << "series,n,m,density_requested,density_actual,k,seed,profitable,algorithm,repeat,iterations,us_per_call,found\n";
        output << std::setprecision(12);
        std::vector<Case> cases;
        for (int n : {10, 25, 50, 100})
            for (double density : {0.05, 0.25, 1.0}) cases.push_back({"size", n, density, n});
        for (int steps : {1, 5, 10, 25, 50, 100}) cases.push_back({"steps", 100, 0.25, steps});
        for (double density : {0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 1.0}) cases.push_back({"density", 100, density, 25});
        int completed = 0;
        for (const auto& item : cases) {
            for (bool profitable : {false, true}) {
                for (unsigned seed : {20261202u, 20261203u, 20261204u}) {
                    const auto graph = generate(item.n, item.density, seed, profitable);
                    // Rotate order to reduce a systematic first/last-algorithm bias.
                    std::vector<std::string> algorithms = {"dag_single", "dag_all", "bf_pipeline"};
                    std::rotate(algorithms.begin(), algorithms.begin() + seed % 3, algorithms.end());
                    for (const auto& algorithm : algorithms) {
                        const bool expected = profitable && (algorithm == "bf_pipeline" || item.steps >= 2);
                        for (int warmup = 0; warmup < 3; ++warmup) measure(graph, algorithm, item.steps, 1, expected);
                        int batch = 1;
                        double estimate = measure(graph, algorithm, item.steps, batch, expected);
                        // Each batch targets >=10 ms where possible; cap cheap cases at 4096 calls.
                        while (estimate * batch < 10000 && batch < 4096) {
                            batch = std::min(4096, std::max(batch + 1, static_cast<int>(std::ceil(10000 / std::max(estimate, 0.01)))));
                            estimate = measure(graph, algorithm, item.steps, batch, expected);
                        }
                        for (int repeat = 1; repeat <= 5; ++repeat) {
                            const double us = measure(graph, algorithm, item.steps, batch, expected);
                            output << item.series << ',' << item.n << ',' << graph.edges.size() << ',' << item.density << ','
                                   << static_cast<double>(graph.edges.size()) / (item.n * (item.n - 1)) << ',' << item.steps << ','
                                   << seed << ',' << profitable << ',' << algorithm << ',' << repeat << ',' << batch << ',' << us << ',' << expected << '\n';
                        }
                    }
                }
                output.flush();
                std::cerr << "Completed " << ++completed << "/50 scenario groups: " << item.series << " n=" << item.n
                          << " density=" << item.density << " K=" << item.steps << " profitable=" << profitable << '\n';
            }
        }
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
