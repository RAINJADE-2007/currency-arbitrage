#ifndef ARBITRAGE_SOLVER_INTERNAL_H
#define ARBITRAGE_SOLVER_INTERNAL_H

#include "arbitrage.h"

namespace arbitrage_detail {

// 同一次调用只校验一次报价，保留原始边号以便网页和命令行还原路径。
struct PreparedGraph {
    ExchangeGraph net;
    std::vector<long double> gain;
    std::vector<std::vector<int>> incoming;
};

Status prepare(const ExchangeGraph& graph, int start, int maxSteps,
               long double feePercent, long double amount, PreparedGraph& prepared);

// 在反图上从 source 做 BFS，得到回到 source 的最少兑换次数。不可达用 n+1。
// 全起点时只考虑编号 >= source 的点，固定起点时 floor 为 0。
std::vector<int> returnDistances(const PreparedGraph& prepared, int source, int floor);

// 仅供校验过的不可变图使用，仍逐条检查路径、金额和阈值。
Status evaluateVerifiedCycle(const ExchangeGraph& graph, const ExchangeCycle& cycle,
                             long double amount, ArbitrageReport& report);
}

#endif
