#include "arbitrage.h"

#include <atomic>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <limits>
#include <locale>
#include <sstream>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace {
Status readError(const std::istream& input) {
    return input.bad() ? Status::FileError : Status::InvalidInput;
}

Status readCount(std::istream& input, int limit, int& count) {
    std::string token;
    if (!(input >> token)) return readError(input);
    std::size_t pos = token[0] == '+' ? 1 : 0;
    if (pos == token.size()) return Status::InvalidInput;
    count = 0;
    for (; pos < token.size(); ++pos) {
        const char ch = token[pos];
        if (ch < '0' || ch > '9') return Status::InvalidInput;
        // 饱和到 limit + 1，任意长度的计数字段均不会溢出。
        if (count <= limit) count = count * 10 + (ch - '0');
    }
    return count > limit ? Status::CapacityExceeded : Status::Ok;
}

#ifdef _WIN32
using FilePath = std::wstring;
FilePath nativePath(const std::string& path) {
    const int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path.c_str(), -1, nullptr, 0);
    if (!size) return {};
    FilePath wide(size, L'\0');
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path.c_str(), -1, &wide[0], size);
    wide.pop_back();
    return wide;
}
#else
using FilePath = std::string;
FilePath nativePath(const std::string& path) { return path; }
#endif

// 独占创建同目录临时文件；并发保存时不会覆盖其他写入者的临时文件。
struct PendingFile {
    FilePath path;
    std::FILE* file = nullptr;
    bool owned = false;

    bool create(const std::string& target) {
        static std::atomic<unsigned long> sequence{0};
#ifdef _WIN32
        const auto pid = GetCurrentProcessId();
#else
        const auto pid = getpid();
#endif
        do {
            path = nativePath(target + ".tmp." + std::to_string(pid) + "." + std::to_string(sequence++));
#if defined(_MSC_VER)
            _wfopen_s(&file, path.c_str(), L"wbx");
#elif defined(_WIN32)
            file = _wfopen(path.c_str(), L"wbx");
#else
            file = std::fopen(path.c_str(), "wbx");
#endif
        } while (!file && errno == EEXIST);
        owned = file != nullptr;
        return owned;
    }

    bool close() {
        const bool ok = std::fclose(file) == 0;
        file = nullptr;
        return ok;
    }

    bool replace(const FilePath& target) {
#ifdef _WIN32
        if (!MoveFileExW(path.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING)) return false;
#else
        if (std::rename(path.c_str(), target.c_str()) != 0) return false;
#endif
        owned = false;
        return true;
    }

    ~PendingFile() {
        if (file) std::fclose(file);
        if (!owned) return;
#ifdef _WIN32
        _wremove(path.c_str());
#else
        std::remove(path.c_str());
#endif
    }
};
}

Status parseGraph(std::istream& input, ExchangeGraph& graph) {
    // Windows 文本工具常给 UTF-8 文件加 BOM。只接受文件开头的完整标记。
    if (input.peek() == 0xef) {
        input.get();
        if (input.get() != 0xbb || input.get() != 0xbf) return readError(input);
    }
    ExchangeGraph next;
    int n, m;
    Status status = readCount(input, MAX_CURRENCIES, n);
    if (status != Status::Ok) return status;
    status = readCount(input, MAX_RATES, m);
    if (status != Status::Ok) return status;
    next.currencies.reserve(n);
    next.index.reserve(n);
    for (int i = 0; i < n; ++i) {
        std::string name;
        if (!(input >> name)) return readError(input);
        status = addCurrency(next, name);
        if (status != Status::Ok) return status;
    }
    next.edges.reserve(m);
    for (int i = 0; i < m; ++i) {
        std::string from, to, token;
        if (!(input >> from >> to >> token)) return readError(input);
        ExchangeEdge edge;
        std::istringstream number(token);
        number.imbue(std::locale::classic());
        if (!(number >> edge.rate) || !number.eof() || !std::isfinite(edge.rate) || edge.rate <= 0)
            return Status::InvalidInput;
        status = findCurrency(next, from, edge.from);
        if (status != Status::Ok) return status;
        status = findCurrency(next, to, edge.to);
        if (status != Status::Ok) return status;
        next.edges.push_back(edge);
    }
    std::string extra;
    if (input >> extra) return Status::InvalidInput;
    if (input.bad() || !input.eof()) return Status::FileError;
    status = validateGraph(next);
    if (status == Status::Ok) graph = std::move(next);
    return status;
}

Status loadFromFile(ExchangeGraph& graph, const std::string& filename) {
    if (filename.empty() || filename.find('\0') != std::string::npos) return Status::InvalidInput;
    std::ifstream input(nativePath(filename).c_str(), std::ios::binary);
    if (!input) return Status::FileError;
    return parseGraph(input, graph);
}

Status saveToFile(const ExchangeGraph& graph, const std::string& filename) {
    if (filename.empty() || filename.find('\0') != std::string::npos) return Status::InvalidInput;
    const Status status = validateGraph(graph);
    if (status != Status::Ok) return status;
    std::ostringstream out;
    out.imbue(std::locale::classic());
    out << graph.currencies.size() << ' ' << graph.edges.size() << '\n'
        << std::setprecision(std::numeric_limits<long double>::max_digits10);
    for (const auto& name : graph.currencies) out << name << '\n';
    for (const auto& edge : graph.edges)
        out << graph.currencies[edge.from] << ' ' << graph.currencies[edge.to] << ' ' << edge.rate << '\n';
    if (!out) return Status::FileError;

    const std::string bytes = out.str();
    PendingFile pending;
    if (!pending.create(filename)) return Status::FileError;
    if (std::fwrite(bytes.data(), 1, bytes.size(), pending.file) != bytes.size() || !pending.close())
        return Status::FileError;
    // 关闭后逐块比对，确认文件完整，再原子替换目标。
    std::ifstream check(pending.path.c_str(), std::ios::binary);
    char buffer[4096];
    std::size_t offset = 0;
    while (check.read(buffer, sizeof buffer) || check.gcount() > 0) {
        const auto size = static_cast<std::size_t>(check.gcount());
        if (bytes.compare(offset, size, buffer, size) != 0) return Status::FileError;
        offset += size;
    }
    if (check.bad() || !check.eof() || offset != bytes.size()) return Status::FileError;
    check.close();
    return pending.replace(nativePath(filename)) ? Status::Ok : Status::FileError;
}
