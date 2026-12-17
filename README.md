# B13 套汇问题与分层 DAG 求解

将每个币种看作顶点，将每条单向报价看作边。给定起始币种、本金、最多兑换次数和单笔手续费，求回到起点时收益率最高的达标路线。命令行和网页使用同一个 C++11 / STL 核心。

[课堂演示](docs/答辩演示.md)　[算法与接口](docs/算法与接口.md)　[本次优化与复测](docs/optimization/2026-12-16/README.md)　[核心性能实验](docs/performance/2026-12-16/REPORT.md)

## 快速运行

**Windows x64 便携版**完整解压后双击“启动套汇工作台.cmd”，保留启动窗口。浏览器若未自动打开，可复制窗口中显示的地址。双击“命令行模式.cmd”可跳过网页。便携版内含 Node.js 和两个 C++ 程序，内置样例可离线运行。[便携版使用说明](docs/便携版使用说明.txt)

**从源码运行**需要 Node.js 18 或更高版本和支持 C++11 的 GCC。项目没有第三方 npm 依赖。在项目根目录执行以下命令。

```sh
npm run build
npm start
```

PowerShell 若不允许运行 `npm.ps1`，可用 `npm.cmd run build` 和 `npm.cmd start`。首次构建后，Windows 可双击 `start.cmd`。默认地址为 [http://127.0.0.1:4173](http://127.0.0.1:4173)。若默认端口已占用，服务会另选空闲端口，以终端显示为准。可用环境变量 `PORT` 显式指定端口，`0` 表示自动选择。服务只监听本机。

- `npm run build` 和 `npm run build:release` 使用 `-O2 -DNDEBUG`。`npm run build:debug` 使用 `-O0 -g`，生成文件同名。测试或发布前请重新构建 Release。
- 编译器优先取 `CXX`，再找 PATH 中的 `g++`。Windows 另检查项目所在盘和 C 盘的 `msys64/ucrt64`、`msys64/mingw64`、`MinGW`。其他位置可设置 `$env:CXX = 'D:\工具链\bin\g++.exe'`。MinGW 构建静态链接 GCC 运行库。
- 输出位于 `build/arbitrage` 和 `build/arbitrage_web`，Windows 后缀为 `.exe`。网页未找到原生程序时可预览，构建后刷新即可。若只需静态预览，可在仓库根目录启动静态文件服务，访问 `web/`。静态预览没有原生计算和联网参考接口。

## 按套汇方法切换汇率图

新环境默认打开三角套汇。顶部六个按钮对应六种交易模型，换图自动调用 C++ 求解。使用图上方的两个条件按钮对照同一张图，每次只改一条倍率。示范单圈采用固定路径和图中内置成本，右边的实际求解可另外指定起点、步数和费用。求解方法仍在“更多计算选项”中选择。

浏览器地址中的 `?method=triangle` 可以换成其他模拟文件名（不含 .txt），同一台电脑上可直接打开指定图。通过“数据来源”可返回综合大网、课堂示例或自定义草稿。详细的报价假设、六组对照结果及 CLI 用法见[模拟图说明](data/methods/README.md)。

## 用原题验证首次运行

选择“题目盈利示例”，起点 USD，本金 100。点预设后点击“运行检测”。费用在“更多计算选项”中修改。命令行用菜单 4 读入 [data/profitable.txt](data/profitable.txt)，再选菜单 11。

| 最多兑换次数 | 每笔费率 | 可复核的结论 |
|---:|---:|---|
| 2 | 0% | 两步内无法回到 USD |
| 3 | 0% | 100 USD → 70 GBP → 665 FRF → 106.4 USD，收益 6.4% |
| 6 | 0% | 两圈回到 113.2096 USD |
| 3 | 3% | 100 × 1.064 × 0.97³ ≈ 97.11 USD，没有达标回程 |

![原题三步闭环，回到 106.4 USD](docs/optimization/2026-12-16/triangular.png)

## 三种算法分别回答什么问题

| 任务 | 网页入口 | CLI | 条件和结果 |
|---|---|---:|---|
| 指定范围内的限步最优回程 | 分层 DAG，运行检测 | 11 | 起点可指定，允许重复绕圈。每笔按比例扣费，比较相对收益率 |
| 有哪些不同的盈利路线 | 检索不同套汇路线 | 12 | 使用起点、费用、步数和本金。简单环只在末尾返回起点，全部起点时去除旋转重复 |
| 原始报价中能否找到一个负环候选 | 切换 Bellman–Ford 后运行检测 | 8 | 全图、零手续费，无指定起点和步数约束。恢复一个候选并复核金额 |

原图可以有环。分层状态是 `(已兑换次数, 币种)`，每次兑换层数加一，因而计算图无环。对起点 s，令 `D[k,v]` 为至多 k 步到达 v 的最大对数倍率。初始仅 `D[0,s] = 0`，其余为负无穷。用 q 表示每笔扣费后的净倍率。

```text
q(u,v) = r(u,v) × (100 − 单笔费率百分数) / 100
D[k,v] = max(D[k−1,v], max { D[k−1,u] + ln q(u,v) | u → v 有报价 })
```

保留上一层最优值时不新增兑换。程序只扩展上一层严格改进的顶点，利用反向 BFS 排除剩余步数内回不到起点的状态。两行数组滚动保存得分，按层保存前驱边编号。具体证明、时间与空间分析见[算法与接口](docs/算法与接口.md)。

- 最多 100 种币、10,000 条有向边，允许自环。步数 1 至 100，网页留空用币种数 n。每笔费率为 0% 至 100% 之间，含 0、不含 100。初始金额和汇率须为有限正数。
- 相对收益须严格超过 `1e-10`。Bellman–Ford 的绝对松弛容差为 `1e-12`。某个候选未过阈值，仍可能有其他达标环。金额超出可表示范围时会提示调整输入。不同编译器的 `long double` 精度和范围可能不同。
- 简单环最多扫描 50,000 次邻接边，最多展示 30 条可计算金额的路线。若显示截断，排序只覆盖已搜索部分。不同起点的利润金额各有计价币种，不能直接相加。

限步最优求解无达标路线时，命令行和网页会区分没有回程、步数不足、费用影响和零费也不达标。网页会识别重复路线，分别标明每圈收益和累计结果。所有金额按固定报价模拟。

## 工作台操作

**看图与比较。** 在数据来源中选择“大网 · 多币种闭环”。它从无套汇基准复制，仅将 EUR → JPY、SGD → AUD、CHF → PLN 三条模拟报价改为 168.8、1.125、4.68。两步无盈利，三步最优收益约 0.2692%，六步约 0.9217%，每笔 0.2% 后六步内无盈利。零费率六步可检索到 4 条简单闭环。全部为合成教学实验。

**对照实验。** 选择“大网 · 多路线套汇”。在全部起点、本金 100、最多 19 步、零费率下，点击“检索不同套汇路线”得到 5 个简单闭环。按 USD 筛选可见两条，选择 USD → CAD → USD，回程为 103.05295 USD。点击或下拉选择币种可查看转入和转出，拖动节点或画布调整位置，按 Ctrl 或 ⌘ 滚动缩放。“适配画布”恢复视图。超过 500 条报价时背景只画部分边，计算、聚焦和汇率表仍使用完整数据。

**改图与检查。** 在汇率表中查询、排序、编辑或删除单向报价。币种改名会同步更新关联边，删除币种会移除相连报价，修改报价、增删币种、改名、应用文本或清空后，可用“撤销上次编辑”恢复图与计算参数。切换数据源会清除撤销记录。“币种管理与原始文本”支持整图编辑，未应用的内容须先应用或撤销。“数据检查工具”可解析 TXT、校验结构或查看原始负对数权重。换图、改价或调整条件后应重新检测。

**导入与保存。** “导入数据”可多选 UTF-8 TXT。每批最多 20 个，合计 10 MiB，单个文件和网页图文本各限 2 MiB。本页最多保留 20 个独立导入项。有效文件分别校验并打开第一个成功项，错误单列，全部失败时保留原图。导入期间换图会取消过期结果。刷新会清除临时列表，编辑或点“保存为草稿”可在当前浏览器、地址和端口保存一份自定义草稿。清空后刷新回到默认大网。换机或长期保存请导出文件。

| 导出按钮 | 保存内容 | 使用方法 |
|---|---|---|
| 导出数据 | UTF-8 原始图 TXT | 可直接重新导入，不含运行参数 |
| 导出计算记录 | 本次条件、检索范围、逐步金额、原始图 TXT | 复查数值，重算时只复制末尾原始图，并重设参数 |
| 保存结果图 | 当前图视角、条件、路线和回程摘要 PNG | 用于展示。图面拥挤时部分标签会隐藏，完整数据见汇率表和计算记录 |

**联网参考。** 选择“联网参考汇率”才会通过本机服务获取 [Frankfurter](https://frankfurter.dev/) 提供的[欧洲央行参考汇率](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html)。USD、EUR、GBP、JPY 的 12 个方向从同日基准折算。页面每分钟检查一次，可手动刷新。留意上游数据日期、最近同步时间和失败提示。只读模式可导出 TXT 快照，算法实验需切回教学数据或导入快照。程序不提供交易功能。

## 验证和复现

```sh
npm run test:all
python tests/oracle.py
python tools/check_evidence.py
```

第一条重新编译后运行 C++ 检查、CLI 文件往返和 6 套 JS 测试。单独 `npm test` 复用现有构建。第二条使用 Python 3.9+ 标准库逐项验证课堂设置和固定种子小图，会多次启动 C++ 进程。第三条只读复算本版存档，检查源文件散列和计时。修改相关源码后，存档与新版不再匹配是正常现象。需要比对本次 Windows 发布程序时追加 `--binary build/arbitrage_web.exe`。

[6 组课堂数据](data/classroom/README.md)可直接从内置列表选择，使用 11 个参数预设。导入同名 TXT 时请手动设置条件。还有 12 张方法模拟图、3 张大网和原题、亏损、平衡、断开分量、近阈值、非法输入等 6 个样例，共 27 份内置数据。

[本版验收与性能对照](docs/optimization/2026-12-16/README.md)包含浏览器流程、独立进程耗时、峰值工作集和本机 HTTP 实测。[同进程核心实验](docs/performance/2026-12-16/REPORT.md)另有 2,250 行原始计时及 150 行汇总。可用 `python benchmarks/run.py --output build/perf-new` 采集到空目录，随后以 `python benchmarks/analyze.py build/perf-new` 生成图表，绘图需 Matplotlib。[12 月 2 日的验收](docs/acceptance/2026-12-02/README.md)和[性能结果](docs/performance/2026-12-02/REPORT.md)保留作历史资料。

## 其他构建方式

CMake 3.16 或更高版本可单独构建原生程序。在未混入其他构建产物的目录中执行。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
ctest --test-dir build -C Release --output-on-failure
node web/server.js
```

CMake 3.16 至 3.19 可在 `build` 目录运行 `ctest -C Release --output-on-failure`。Visual Studio 生成器通常使用 `build/Release`。网页按 `build/`、`build/Release/`、`build/Debug/` 的顺序找程序，避免混用旧构建。MinGW 搭配 Ninja 时请把工具链加入 PATH，并在配置命令中显式指定 `-G Ninja -DCMAKE_CXX_COMPILER=g++`。

只需要命令行时，在工程根目录直接编译。

```sh
g++ -std=c++11 -O2 -pipe -Wall -Wextra -Wpedantic -Iinclude src/main.cpp src/dag.cpp src/search.cpp src/solver_common.cpp src/graph.cpp src/detector.cpp src/cycle.cpp src/data_io.cpp -o arbitrage
```

Windows 推荐上面的 npm 或 CMake 构建，按文件单独编译，可避开部分 MinGW 对中文临时路径的限制。IDE 控制台工程请加入 `src/` 中全部 8 个 CPP，头文件目录设为 `include/`，工作目录设为项目根目录，使用 UTF-8。网页入口 `web/bridge.cpp` 和测试入口均有独立的 main 函数。

## 代码入口

| 文件 | 负责的功能 |
|---|---|
| [arbitrage.h](include/arbitrage.h) | 共用类型、状态、容量和 A1 至 D3 接口 |
| [graph.cpp](src/graph.cpp)、[data_io.cpp](src/data_io.cpp) | 图校验、读入、保存、错误保护 |
| [solver_common.cpp](src/solver_common.cpp)、[dag.cpp](src/dag.cpp)、[search.cpp](src/search.cpp) | 费用与回程距离、分层最优、简单环排名 |
| [detector.cpp](src/detector.cpp)、[cycle.cpp](src/cycle.cpp) | 负环检测、前驱恢复和逐笔金额复核 |
| [main.cpp](src/main.cpp)、[bridge.cpp](web/bridge.cpp) | 命令行菜单、原生接口和多请求协议 |
| [server.js](web/server.js)、[native-engine.js](web/native-engine.js) | 本机服务、请求队列、超时与进程复用 |
| [app.js](web/app.js)、[workbench.js](web/workbench.js)、[results.js](web/results.js)、[result-image.js](web/result-image.js) | 交互、参数校验、结果和导出 |
| [samples.js](web/samples.js)、[draft.js](web/draft.js)、[batch-import.js](web/batch-import.js) | 样例与预设、草稿、独立文件导入 |
| [graph-view.js](web/graph-view.js)、[network-layout.js](web/network-layout.js) | 节点布局、聚焦、高亮、拖动和缩放 |
| [reference-rates.js](web/reference-rates.js)、[reference-feed.js](web/reference-feed.js) | 可选参考数据的缓存、刷新和取消 |
| [portable.py](tools/portable.py) | 将已经构建的 Windows 程序、本地 Node.js、许可和样例放入新包 |
