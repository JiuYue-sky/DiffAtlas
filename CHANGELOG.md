# 更新日志 / Changelog — `DiffAtlas`

所有重要变更均遵循 [语义化版本规范 (SemVer)](https://semver.org/) 与 [约定式提交 (Conventional Commits)](https://www.conventionalcommits.org/)。  
*All notable changes follow Semantic Versioning and Conventional Commits.*

---

## [0.2.1] - 2026-12-12

### 中文更新说明

- **消除 Python / C++ / Vue SFC / TS-JS 等解析器的平方级性能退化**：
  - 修复 `src/core/py-import-parser.ts` 在逻辑语句切分循环中逐字符调用 `buf.trim()` 导致的 $O(L^2)$ 退化（改用 $O(L)$ 分片累加与 `hasNonWs` 状态标记，并消除未闭合 `if`/`except` 语句头正则的重叠量词回溯）；单份 250 KB 多行字典 `.py` 文件解析耗时由约 10.4 秒降至约 2–15 毫秒，含 15 份 150 KB 字典在内的 1,770 个 Python 文件冷扫描可在约 350–470 毫秒内完成（同进程二次热扫约 70 毫秒）。
  - 修复 `src/core/cpp-import-parser.ts` 在长单行多字符串常量上逐 `"` 切片 `chars.slice(lineStart, i).join('')` 的 $O(L^2)$ 退化（350 KB 单行 15,000 字符串表降至约 7 毫秒）。
  - 将 TS/JS、Vue/Svelte/Astro SFC、Rust、Java/Kotlin、C# 解析器语句边界正则中的前导 `\s*` 收窄为水平空白 `[ \t]*`，消除大模板/大块注释被掩码为数万空行时的跨换行重复扫描（249 KB Vue SFC 由约 1.48 秒降至约 18 毫秒）；并将 `ImpactAnalyzer` 源码异步读取并发批次从 `4` 调优至 `16`。
- **修复 Git 子目录工作区 `.gitignore` 继承与规则语义偏差**：
  - `inspectWorkspaceFiles` 与 `GitignoreMatcher` 现会在目录枚举前先定位上层 Git 仓库根（`findEnclosingGitRootSync`），当 `workspacePath` 指向仓库内受跟踪子目录（如 Monorepo 子包或 `tools/`）时自动继承仓库根 `.git/info/exclude`、根 `.gitignore` 及中间祖先目录 `.gitignore`；若用户显式打开位于被忽略目录内的独立子目录（如 `out/_probe`），则不会误用将其整体排除的上层规则。
  - 按 `gitignore(5)` 逐级父目录排除语义重构匹配逻辑：修复白名单模式（`*` + `!*/` + `!*.md`）下否定目录规则 `!*/` 误把子目录普通文件全部反忽略的缺陷、修复 `!` 否定规则绕过已排除父目录的缺陷，以及 Windows/macOS 大小写不敏感路径匹配失配问题（20+ 复杂规则矩阵与原生 `git check-ignore` 零偏差）。
- **增强 Python 虚拟环境与 `site-packages` 自动剪枝**：
  - 将真实虚拟环境条件检测从精确名 `venv`/`env` 扩展至带前后缀的自定义命名（如 `.venv-gacha`、`venv-312`、`my-venv`、`env_prod`，均需实测存在 `pyvenv.cfg` 或 `activate` 脚本，绝不误伤 `src/env/`、`env-config/`、`environment/`），并将 `site-packages` 纳入默认排除目录。
- **文档与版本同步**：将 `package.json`、`package-lock.json`、`plugin.json`、`DIFFATLAS_IDENTITY`、中英文 README 与 `docs/` 双语专题文档统一同步至 `0.2.1`，并补充说明子目录 `.gitignore` 继承规则及解析缓存仅驻留常驻 MCP 进程内存的边界。

### English release notes

- **Eliminated quadratic parser stalls across Python, C/C++, Vue/Svelte/Astro SFC, and TS/JS**:
  - Fixed `O(L^2)` statement splitting in `src/core/py-import-parser.ts` caused by calling `buf.trim()` on every character inside multiline literals, replacing it with `O(L)` slice-chunk accumulation plus a `hasNonWs` flag, and removed overlapping quantifiers in the suite-header prefix regex; a single 250 KB Python dict file dropped from ~10.4 s to ~2–15 ms, and cold-scanning 1,770 Python files (including 15 × 150 KB dict files) completed in ~350–470 ms (~70 ms warm in-process).
  - Replaced `chars.slice(lineStart, i).join('')` on every `"` in `src/core/cpp-import-parser.ts` with an in-place `O(L)` `#include`/`#import` prefix check (~7 ms on a 350 KB single-line string table).
  - Narrowed leading statement-boundary whitespace from `\s*` to horizontal `[ \t]*` across TS/JS, SFC, Rust, JVM, and C# parsers so thousands of blanked template or block-comment lines never rescan quadratically (~1.48 s → ~18 ms on a 249 KB Vue SFC), and tuned `ImpactAnalyzer` async source-read batch size from `4` to `16`.
- **Fixed subproject `.gitignore` inheritance and `gitignore(5)` matching parity**:
  - `inspectWorkspaceFiles` and `GitignoreMatcher` now locate the enclosing Git root before walking directories so subproject `workspacePath` scans inherit root `.git/info/exclude`, root `.gitignore`, and intermediate ancestor `.gitignore` files — while safely skipping ancestor rules when the user explicitly selects a directory living inside an ignored parent (e.g., `out/_probe`).
  - Reworked rule matching around per-ancestor evaluation to match `git check-ignore`: negated directory-only rules (`!*/`, `!docs/`) no longer un-ignore regular files inside subdirectories, `!` rules cannot resurrect files under an excluded parent directory, and case-insensitive platforms (`win32`/`darwin`) match rules case-insensitively.
- **Expanded Python virtualenv & `site-packages` auto-pruning**:
  - Generalized verified Python virtualenv detection (`pyvenv.cfg` / `Scripts/activate` / `bin/activate`) to cover prefixed/suffixed venv names such as `.venv-gacha`, `venv-312`, `my-venv`, and `env_prod` (without ever ignoring ordinary `src/env/`, `env-config/`, or `environment/` source folders) and added `site-packages` to `DEFAULT_IGNORED_DIRS`.
- **Version & documentation sync**: bumped `package.json`, `package-lock.json`, `plugin.json`, `DIFFATLAS_IDENTITY`, bilingual READMEs, and `docs/` guides to `0.2.1`, clarifying enclosing `.gitignore` inheritance and in-memory Worker parse-cache scope.

### 本地验证 / Local verification

1. Windows x64（Node.js 24.19.0）执行 `npm run verify:global`：类型检查、单文件构建、12 个测试文件共 **79 项单元与回归测试**、**15 项洁净室自检**全部零警告通过；官方 Windows `agy.exe` 对暂存目录、`.zip` 归档包及零 `node_modules` 解压目录执行 `agy plugin validate --strict` 全部通过。Passed typecheck, build, 79 tests across 12 test files, 15 cleanroom self-audit checks, and `agy plugin validate --strict` on staging, release zip, and extracted zero-`node_modules` directories on Windows x64.
2. 多轮对抗压测与真实 Windows Stdio 端到端验证：全部 8 大语言解析器在 250–350 KB 对抗单文件上均在 18 毫秒内完成；20+ 复杂 `.gitignore` 规则矩阵与真实 `git check-ignore` 零偏差；3.27 万磁盘文件模拟仓库根（含 2.5 万 `out/`、2,500 `.venv-gacha/`、5,000 被忽略 `tools/` 依赖）228 毫秒完成扫描，`tools/` 子目录正确继承根 `.gitignore` 126 毫秒完成，`out/_probe` 92 毫秒正常解析，3,909 文件 / 1,770 `.py`（含 15 × 150 KB 字典）冷扫 349 毫秒 / 同进程热扫 70 毫秒，20,005 有效文件 88 毫秒快速拦截返回 `WORKSPACE_TOO_LARGE`。非 Windows 桌面宿主机未经实机人工测试。Verified all 8 parsers (< 18 ms on 250–350 KB adversarial inputs), 0 mismatches vs `git check-ignore`, and full-stack Windows Stdio MCP scenarios; non-Windows desktop hosts remain untested on physical hardware.

---

## [0.2.0] - 2026-12-12

### 中文更新说明

- **严格工作区文件规模预算与前置拦截（`WORKSPACE_TOO_LARGE`）**：将原先默认 5,000 普通文件加 Git 变更追加的静默截断行为，升级为全入口统一的 **20,000 个待扫描文件硬上限**（包含已删除的受跟踪文件，可通过 `DIFFATLAS_MAX_FILES` 在 `1..20000` 范围内下调）。目录枚举改用流式 `fs.promises.opendir`，超限时在启动 Git 或解析源码前毫秒级返回可操作提示，引导将 `workspacePath` 指向具体子项目，并明确说明 `targetFiles` 仅用于指定影响分析起点；同时为 `git status` 增加 `-- .` 子包路径限定及输出超限降级提示。
- **扫描超时配置、取消信号传导与解析工作线程隔离（`SCAN_TIMEOUT`）**：支持通过 `DIFFATLAS_TOOL_TIMEOUT_MS`（`100..300000` 毫秒）自定义扫描熔断上限；主线程 `withTimeoutCircuitBreaker` 将 `AbortSignal` 全链路传导至目录遍历、`git` 子进程树终止、异步文件读取、协作式时间片检查点以及最多 2 并发的 `StdioImpactAnalyzer` 工作线程池。当同步索引或磁盘读取卡死触发超时时，立即终止对应 Worker 线程，保证 Stdio 主线程持续响应后续请求，且绝不将未完成或超时的半截结果写入解析缓存与热缓存；并发共享扫描采用引用计数（`joinScan`），仅在最后一个等待方取消或超时时才中止底层扫描。
- **扫描热点性能优化**：为 TS/JS、Vue/Svelte/Astro、Go、Rust、C/C++、Java/Kotlin、C# 解析器统一引入单遍递增的 `createLineLookup` 行号游标，消除大单文件多处导入时的重复前缀扫描；低置信度与未解析导入告警在达到展示上限（40 条）后立即停止收集，消除海量未解析引用热扫描时的平方级去重阻塞。
- **面板超时协同、错误恢复与双语提示完善**：服务端渲染 `ui://diffatlas/app.html` 时动态注入 `<meta name="diffatlas-scan-request-ms">`（服务端超时 + 2,000 毫秒余量），确保面板优先展示服务端返回的结构化可操作提示而非客户端通用 RPC 超时；初始工具报错后阻止面板自动重复重扫，切换到有效子项目时自动清除旧错误卡片；新增 `WORKSPACE_TOO_LARGE`、`SCAN_TIMEOUT` 与 Git 状态输出超限提示的中英文即时往返翻译，同时保持 CLI / 模型侧英文诊断原文不变。
- **文档与版本同步**：`package.json`、`plugin.json`、插件身份常量、中英文 README 及 `docs/` 下的适用边界、安装排错、架构设计与发版指南统一升级至 `0.2.0`。

### English release notes

- **Strict workspace file budget & fast pre-parse rejection (`WORKSPACE_TOO_LARGE`)**: replaced the previous 5,000-file soft cap with a strict **20,000-eligible-file ceiling** across all scan entrypoints (including deleted tracked files, configurable downward via `DIFFATLAS_MAX_FILES` in `1..20000`). Directory enumeration streams via `fs.promises.opendir` and rejects oversized workspaces with an actionable `WORKSPACE_TOO_LARGE` error before spawning Git or reading source files, advising users to set `workspacePath` to a subproject (`targetFiles` only selects starting points for analysis). Scoped `git status` to `-- .` and added clean degradation when Git status output exceeds capture limits.
- **Configurable scan deadlines, end-to-end cancellation & worker-thread parser isolation (`SCAN_TIMEOUT`)**: added `DIFFATLAS_TOOL_TIMEOUT_MS` (`100..300000` ms) and wired `AbortSignal` propagation through `withTimeoutCircuitBreaker`, directory enumeration, `git` process-tree termination, `fs.promises.readFile`, cooperative event-loop checkpoints, and a bounded 2-worker `StdioImpactAnalyzer` pool. Timed-out synchronous parser workers are terminated immediately so MCP stdio stays responsive and interrupted runs never commit partial entries to parse or warm caches. Shared in-flight scans track active waiters (`joinScan`) and abort only when the last caller leaves.
- **Parser & warm-scan performance**: replaced repeated prefix newline scans across TS/JS, SFC, Go, Rust, C/C++, JVM, and C# parsers with a forward-cursor `createLineLookup`, and capped unresolved/low-confidence warning collection at the 40-item display budget instead of running quadratic `.some()` deduplication across tens of thousands of unresolved edges.
- **UI deadline coordination, post-error recovery & bilingual notices**: `ui://diffatlas/app.html` now receives `<meta name="diffatlas-scan-request-ms">` (`server timeout + 2,000 ms`) so the workbench surfaces actionable server errors before tripping its own client timeout; initial tool errors suppress duplicate auto-bootstrap scans and clear automatically once a valid subproject loads; added live `EN <-> 中文` translations for `WORKSPACE_TOO_LARGE`, `SCAN_TIMEOUT`, and Git output-limit notices while keeping CLI/model output in English.
- **Version & documentation sync**: bumped `package.json`, `plugin.json`, `DIFFATLAS_IDENTITY`, bilingual READMEs, and `docs/` guides to `0.2.0`.

### 本地验证 / Local verification

1. Windows x64（Node.js 24.19.0）执行 `npm run verify` 与 `npm run verify:global`：类型检查、单文件打包、11 个测试文件共 **73 项单元与集成测试**、**15 项洁净室自检**全部零警告通过；官方 Windows `agy.exe`（`1.5.21`）对暂存目录、`.zip` 归档包及零 `node_modules` 解压目录执行 `agy plugin validate --strict` 全部通过。Passed typecheck, build, 73 tests, 15 cleanroom self-audit checks, and `agy plugin validate --strict` across staging, archive, and extracted global directories on Windows x64.
2. 零依赖全局候选包真实 Windows Stdio 复测：NTFS 20,005 文件目录在 4 个扫描入口均于 73–102 毫秒内返回 `WORKSPACE_TOO_LARGE`，紧接同一连接查询子项目立即恢复；同步阻塞超时实验在阻塞期间 Stdio `listTools` 5 毫秒响应，超时熔断后阻塞 Worker 被终止且后续请求（`cacheHit: false` → `cacheHit: true`）无脏缓存正常执行。3,500 文件 / 63,000 未解析引用的热扫描由约 8.1 秒降至约 73 毫秒。Verified 20,005-file fast rejection, worker termination on timeout, post-timeout continued requests on the same stdio connection, and 73 ms warm scans on 3,500-file unresolved-import stress fixtures.
3. Windows Antigravity 内置 Chromium WebView 面板实机交互验证：覆盖宿主触发与面板内手动触发的 `WORKSPACE_TOO_LARGE`、`SCAN_TIMEOUT`、不重载页面切换子项目并继续执行 `Simulate Impact` 请求，以及中英文提示原地往返切换，全程零控制台错误。非 Windows 桌面宿主机未经实机人工测试。Verified live WebView UI error prompts, post-timeout recovery without page reload, `Simulate Impact`, and live EN/ZH notice switching with zero console errors; non-Windows desktop hosts remain untested on physical hardware.

---

## [0.1.2] - 2026-12-01

### 中文更新说明

- **首页文档重构**：重写中英文 README，把架构蓝图、载体兼容矩阵、MCP 工具表与项目目录树移出首页（这些内容已由 `docs/` 下的架构、安装、适用范围文档覆盖），首页只保留定位、使用场景、核心能力、快速开始、适用边界与文档索引。
- **阅读时长**：英文 README 从约 14 分钟降到约 5 分钟，中文 README 从约 15 分钟降到约 4.5 分钟。
- **补充 CLI 前置步骤**：快速开始新增 Antigravity CLI（`agy`）的安装与验证步骤，并说明插件安装器会直接从 Git 仓库克隆插件；修正原文只给命令、未交代「需先安装 CLI」的问题。
- **语言互跳**：中英文 README 保留双向跳转，仓库主页默认展示英文，首屏即可切换到简体中文版。
- **版本号统一**：`plugin.json`、`package.json`、插件身份常量与文档中的产物文件名同步升至 `0.1.2`。
- **无功能变更**：本版本只包含文档与版本号调整，插件运行时行为与 v0.1.1 完全一致。

### English release notes

- **Homepage rewrite**: rebuilt both READMEs in English and Simplified Chinese. The architecture blueprint, surface compatibility matrix, MCP tool table and project directory tree moved out of the homepage — that material is already covered by the architecture, installation and scope documents under `docs/`. The homepage now keeps only positioning, use cases, core capabilities, quick start, boundaries and a documentation index.
- **Reading time**: the English README dropped from roughly 14 minutes to about 5 minutes, and the Chinese one from roughly 15 minutes to about 4.5 minutes.
- **CLI prerequisite documented**: quick start now includes the Antigravity CLI (`agy`) install and verification steps, and states that the plugin installer clones directly from a Git repository. Previously the commands were listed without mentioning that the CLI has to be installed first.
- **Language switch**: both READMEs keep a working two-way switch. The repository homepage shows English by default and links to the Simplified Chinese version from the first screen.
- **Version alignment**: `plugin.json`, `package.json`, the plugin identity constant and the artifact filenames used in the documentation are now `0.1.2`.
- **No functional changes**: this release only touches documentation and version numbers; runtime behaviour is identical to v0.1.1.

---

## [0.1.1] - 2026-12-01

### 中文更新说明

- 复用会话面板时跟随宿主新指定的工作区，保留可选的宿主目录；全局侧栏空参数重开时保留手选目录。重叠刷新按请求发起顺序决定哪份结果可以写入缓存，普通读取优先等待正在进行的刷新。
- 依赖分析器对未命中解析缓存的源码分批读取，每批最多 4 个文件，再按原顺序生成依赖图。改善了 Windows 默认临时目录中千文件冷扫描的耗时。
- 全局构建完成后，将开发工作区中同源的旧 DiffAtlas 副本完整移出插件发现目录；无法识别的同名插件会报告冲突。检查点列表与工作台统一返回相同格式的工作区路径，预览已失效的检查点时，提示可随界面切换中英文。
- 全局安装使用 Antigravity 官方的用户插件目录。侧栏和会话侧面板沿用同一工作台入口。宿主提供唯一可用工作区时可自动打开；没有明确目标时，可从最近目录选择或输入本地目录的绝对路径。
- 全局启动不再扫描最近打开的项目或启动器所在目录。手动选择无效时显示错误；切换目录时隔离各项目的数据和检查点。
- 构建和自检增加全局安装的暂存方式，避免开发镜像和全局插件同名。快照测试改用临时产物，保留干净构建生成的发布文件。
- 插件清单按本机官方指南列出的字段校验。许可证、关键字及联系信息保留在 npm 元数据中。
- 全局侧栏复用已打开的面板时保留手动选择，并标出选择来源。此次本机部署将旧数据复制到宿主提供的数据目录，保留原始快照和 50 个恢复点。
- 改动范围及跨模块提醒随面板语言即时切换。同样处理 Git 扫描降级、动态依赖、文件预览回退和回滚提示，保留路径、错误码和外部诊断原文。
- 工作区路径旁的按钮由「打开文件夹」改为「加载工作区」，避免被误认为会打开系统文件管理器。再次提交当前已显示的工作区（忽略分隔符、大小写和末尾斜杠差异）时，保留面板内容并原地强制刷新，不再先清空。

### English release notes

- Reused conversation panes follow the workspace requested by the host and keep the host directory choices available. An empty global invocation preserves the manual selection. Only the newest refresh can update the workbench cache, and ordinary reads join a pending refresh.
- The dependency analyzer reads up to four uncached source files at a time and builds the graph in workspace order. This reduced cold-scan time for 1,000 files in the default Windows temp directory.
- Global builds preserve the previous DiffAtlas workspace copy outside plugin discovery and report unrecognized name collisions. Checkpoint lists and workbench results use the same workspace path format. Missing-checkpoint preview errors now follow the selected UI language.
- The global sidebar and conversation side pane open the same workbench. A single workspace advertised by the host opens automatically. When the target is unclear, select a recent folder or enter an absolute directory path.
- Global startup skips the launch directory and previously used projects. Invalid selections report an error. Workspace switches keep file and checkpoint data scoped to the selected directory.
- Build and audit support staging outside workspace plugin discovery for global installations. Snapshot tests compile into temporary storage to preserve the release bundles.
- The manifest audit follows the fields documented by the installed host. The npm package retains license, keyword and contact metadata.
- A reused global view labels the manually selected workspace. This local upgrade copied the existing data to the host-provided directory and preserved all 50 checkpoints.
- Scope and cross-module warnings now follow the workbench language immediately, including notices already on screen. Git scan, dynamic dependency, file preview and rollback notices also follow the selected language. Paths, error codes and external diagnostics are preserved.
- The button beside the workspace path is now labeled "Load workspace" instead of "Open folder", so it no longer suggests opening the system file manager. Submitting the workspace already on screen (ignoring separator, case and trailing-slash differences) keeps the panel and forces an in-place refresh instead of clearing it first.

### 本地验证 / Local verification

1. 上一轮冷扫描优化在官方 Node.js 20.20.2、22.23.5 的 Windows x64（默认 C 盘临时目录）及 WSL2 Ubuntu 24.04.3 x64 环境各通过类型检查、51 项测试和 15 项自检。The cold-scan optimization passed type checking, 51 tests and 15 audit checks on both runtimes and platforms in that round.
2. Windows 和 Linux 两个 Node.js 版本各通过 13 项独立 MCP 协议检查，覆盖全局入口、工作区路径及失效检查点错误。两个压缩包与全局安装目录的 27 个文件逐个匹配。Thirteen stdio checks passed per platform and runtime. Both archives matched all 27 installed files.
3. 在 Windows 的 Antigravity 2.36.0 实测冷启动、全局入口、其他项目会话的侧面板、手动切换、无效目录恢复和历史快照读取。Verified both desktop entrypoints, manual selection, recovery from an invalid path and access to the existing checkpoints. The official agy CLI was unavailable locally.
4. 在反重力全局面板实测同一条改动范围提醒和已显示的目录错误提示，均可中文 → English → 中文往返切换。Both visible notices switched languages in place in the desktop host.
5. 在 Windows Antigravity 2.36.0 重新加载全局插件，实际预览已失效的临时检查点，提示可中文 → English → 中文往返切换。工作区旧镜像的 27 个文件完整保留，原项目仍显示 50 个恢复点。Verified the missing-checkpoint message in both languages in the desktop host. All 27 files from the retired mirror and the original project's 50 checkpoints were preserved.
6. Windows 默认 C 盘临时目录的千文件冷扫描此前在 Node 20 / 22 下分别用时 3.57 / 3.14 秒。修复后各用 5 个新建工作区复测，冷扫描分别为 1.40–1.64 秒和 1.40–1.56 秒，修改一个文件后的重扫为 247–278 毫秒，均达到原门槛（冷扫描 2.50 秒，增量 350 毫秒）。Across five fresh workspaces per runtime, cold scans took 1.40–1.64 s on Node 20 and 1.40–1.56 s on Node 22. Single-file edits rescanned within 278 ms.
7. Linux 验证覆盖构建、测试和协议自检。Linux Antigravity 桌面、macOS 实机及官方 agy CLI 均未实测。Linux coverage includes the build, tests and protocol audit. The Linux desktop host, macOS and the official agy CLI were untested.
8. Windows Antigravity 2.36.0 从全局侧栏打开 C 盘千文件工作区，冷加载的服务端总耗时为 2.01 秒，面板显示 1000 个代码文件、799 条依赖边。The Windows host reported 1,000 indexed files, 799 dependency edges and 2.01 s of server time on a global workbench cache miss.
9. 使用全局安装包的 HTML、真实 MCP 服务和 SDK AppBridge 在浏览器验证 A/B 目录切换、全局空参复用、宿主与手选响应交错。新增两项缓存回归测试，覆盖旧扫描最后完成以及刷新期间有普通读取的情况。Browser checks exercised the installed workbench through the SDK bridge. Regression tests cover out-of-order scan completion and reads during a refresh.
10. 本次工作区及刷新修复在 Windows x64 和 WSL2 Ubuntu 24.04.3 x64 上使用 Node.js 20.20.2、22.23.5 各通过 53 项测试和 15 项自检。The workspace and refresh fixes passed all 53 tests and 15 audit checks in each of the four platform/runtime combinations.
11. 「加载工作区」按钮与原地刷新改动新增 3 项回归测试（Windows 分隔符、大小写、末尾斜杠及 UNC 路径比较，按钮与提示文案），Windows x64 本地共通过 56 项测试和 15 项自检。版本徽章、离线安装示例和指定版本安装命令同步更新为 `v0.1.1`。The "Load workspace" button and in-place refresh add three regression tests covering Windows separator, case, trailing-slash and UNC path comparison plus the button and hint copy. All 56 tests and 15 audit checks passed locally on Windows x64. Version badges, offline install examples and the pinned install command now reference `v0.1.1`.

## [0.1.0] - 2026-11-27

### 中文更新说明（首个 GitHub 正式版 · 面向 Google Antigravity `agy` 生态）

- **原生 Google Antigravity (`agy`) 五支柱插件包体 + 零编译直装分发**：
  - 完整对齐官方 `https://antigravity.google/schemas/v1/plugin.json`（含 `$schema`、`displayName`、`suggestedPrompts`、`author`、`license`、`keywords` 与双主题 `assets/logo.svg`），内置 `mcp_config.json`、`hooks.json`、`skills/diffatlas/SKILL.md` 与 `rules/AGENTS.md`。
  - 随仓库提供零 `node_modules` 依赖的纯 JS/HTML 运行时产物（`dist/server/index.mjs`、`dist/hooks/lifecycle-hook.cjs`、`dist/ui/app.html`），支持 Windows / macOS / Linux 三平台通过 `agy plugin install https://github.com/JiuYue-sky/DiffAtlas` 一键零编译开箱即用，并新增跨平台独立发布打包脚本 `scripts/package-release.mjs` 与 GitHub Actions Tag 自动打包工作流。
- **可复用 Antigravity MCP App 生态基础套件（`src/kit/`）**：
  - 沉淀 `PathGuard`（规范化 `realpath` 沙箱、防符号链接/Junction 逃逸、敏感文件黑名单、脱敏与防间接提示词注入）、`ProcessGuard` 跨平台进程树熔断、`PluginStateStore`（`${PLUGIN_DATA}` 状态持久化）、`ChunkChannel`（`<= 3` 并发分片流式传输）、`McpPluginShell`、`UiShell` React 桥接及 `SelfAudit` 零 `node_modules` 洁净室校验引擎。
- **确定性多语言文件级依赖影响图引擎（`src/core/`，8 大主流语言家族）**：
  - 零 `node-gyp` 原生编译依赖、零新增第三方包；完整支持 **TypeScript / JavaScript**（`import` / `import type` / Barrel `export`、TS 5.0+ 数组 `extends` + Monorepo 子包 `tsconfig.json` + 多 `references` + 精确/通配 `paths`、CommonJS `require()`）、**Vue / Svelte / Astro SFC**（`<script>` / `<script setup generic="...">` / frontmatter 精确行号保真、Emoji UTF-16 偏移免疫与 JSON-LD 忽略）、**Python**（相对/多行括号/紧凑相对导入与 `importlib`）、**Go**（`go.mod` / `replace` / 大包高扇出 / 同包 `_test.go` / `vendor` 与 `testdata` 跳过 / `plugin.Open`）、**Rust**（Cargo 工作区及 `[lib]` 自定义名与路径、`mod r#type`、`#[path]`、`use crate::/super::/self::`、`extern crate`、`include!()` 及生命周期 `'a` 免疫）、**C / C++**（本地与 `include/` 头文件、`.inl/.ipp/.tpp`、行内注释 `#include`、`#import`、`dlopen`）、**Java / Kotlin**（嵌套注解、`const val`、`@Composable`、Kotlin 插值模板、反引号包名、显式/静态/同包/通配导入与 `Class.forName`）及 **C#**（Allman 换行命名空间、嵌套方括号特性、`delegate`、插值字符串、类型过滤式命名空间 `using`、`using var` 安全区分与 `Assembly.Load`）。
  - 支持根目录与嵌套子目录 `.gitignore`、`.git/info/exclude`、Windows UTF-8 BOM 及安全识别真实 Python 虚拟环境与 `target/debug`、`obj/Debug`、`.NET bin/Debug` 构建产物（避免误伤 `src/env/`、`src/build/`、`src/target/`、`tools/bin/` 业务目录）；大仓库超 `maxFiles` 上限时仍强制保留全部 Git 变更文件；非 Git 目录跳过无谓 `git` 子进程并秒级降级。
  - 提供 1～2 跳反向波及分析（精确传递测试归因与最小置信度传播）、全语言关联测试文件推荐、按需懒加载语言索引、拓扑感知增量缓存与 CLI Markdown 证据报告。
- **独立双语文档与透明免责声明（`docs/`）**：
  - 完整拆分英文（`.md`）与简体中文（`.zh-CN.md`）六大专题文档，包含 [适用范围与当前不足](./docs/SCOPE_AND_LIMITATIONS.zh-CN.md) 与 [跨平台实机测试状态与兼容性免责声明](./docs/PLATFORM_TESTING_DISCLAIMER.zh-CN.md)（如实声明仅 Windows 经作者实机测试，非 Windows 宿主机请谨慎下载）。
- **毫秒级 Agent 时光机（`SnapshotEngine` + 异步 `PreToolUse` / `PostToolUse` Hooks）**：
  - 采用异步 `stdin` 流式读取彻底规避 macOS/Linux 下 Go 宿主管道 `EAGAIN` 异常并确保 3.5 秒 `fail-open` 看门狗真实生效；升级工作区并发锁（40 次重试）保障同轮并行多文件编辑零丢点。
  - 支持三方人工修改冲突拦截、强制回滚前备份（Undo-of-Undo）、单文件/整轮回滚、规范化空目录清理、macOS/Linux 可执行权限位（`0755`）保留与回滚权限人类独占（`visibility: ["app"]`）。
- **交互式 MCP App 可视化工作台（`src/ui/`）**：
  - 零外链单文件内联 SVG 分层影响图（吸顶列标题、点击查 `file:line` 证据、单文件 What-If 预演）、可折叠文件树、原生 `fileView` 跳转与 `-32601` 内联分屏回退（支持 Pointer Capture 上下拖动调整占比并持久化）、`updateModelContext()` 上下文胶囊、实时宿主亮/暗主题同步、与宿主隔离的 `EN / 中文` 切换按钮、快速切换工作区竞态防护以及诊断耗时面板。

### English Release Notes (Initial Public Release for the Google Antigravity `agy` Ecosystem)

- **Native 5-Pillar Google Antigravity (`agy`) Plugin & Zero-Build Distribution**:
  - Strictly conforms to `https://antigravity.google/schemas/v1/plugin.json` (`$schema`, `displayName`, `suggestedPrompts`, `author`, `license`, `keywords`, dual-theme `assets/logo.svg`) alongside `mcp_config.json`, `hooks.json`, `skills/diffatlas/SKILL.md`, and `rules/AGENTS.md`.
  - Ships deterministic zero-`node_modules` pure-JS/HTML runtime bundles (`dist/server/index.mjs`, `dist/hooks/lifecycle-hook.cjs`, `dist/ui/app.html`) so `agy plugin install https://github.com/JiuYue-sky/DiffAtlas` works immediately with zero build step across Windows, macOS, and Linux, backed by `scripts/package-release.mjs` and automated Tag Release GitHub Actions.
- **Reusable Antigravity MCP App Plugin Kit (`src/kit/`)**:
  - Provides domain-agnostic `PathGuard` (canonical `realpath` sandbox, symlink/junction & sensitive-file blocking, secret/path redaction), cross-platform `ProcessGuard` process-tree breaker, `${PLUGIN_DATA}` `PluginStateStore`, bounded `ChunkChannel` (`<= 3` concurrency), `McpPluginShell`, `UiShell` React bridge, and isolated zero-`node_modules` `SelfAudit` cleanroom verification.
- **Deterministic Multi-Language Blast-Radius Engine (`src/core/`, 8 Mainstream Language Families)**:
  - Zero native C++ addons (`node-gyp`-free) and zero extra runtime dependencies; parses **TypeScript / JavaScript** (TS 5.0+ array `extends`, monorepo nested `tsconfig.json`, multi-`references`, exact/wildcard `paths`, barrel re-exports, CJS `require()`), **Vue / Svelte / Astro SFCs** (UTF-16 emoji-safe `<script>` / Vue 3.3+ `generic` / frontmatter & JSON-LD immunity), **Python**, **Go** (`go.mod` / `replace` / high-fanout packages / same-package `_test.go` / `vendor` & `testdata` filtering / `plugin.Open`), **Rust** (Cargo workspaces & custom `[lib]` name/path, `mod r#type`, `#[path]`, `use crate::/super::/self::`, `extern crate`, `include!()`, lifetime `'a` immunity), **C / C++** (`#include "..."` & `include/` roots, `.inl/.ipp/.tpp`, inline-commented `#include`, `#import`, `dlopen`), **Java / Kotlin** (nested annotations, `const val`, `@Composable`, Kotlin string templates, backtick packages, explicit/static/same-package/wildcard imports, `Class.forName`), and **C#** (Allman namespaces, nested-bracket attributes, `delegate`, interpolated strings, type-filtered namespace `using`, `using var` immunity, `Assembly.Load`).
  - Supports root + nested `.gitignore`, `.git/info/exclude`, UTF-8 BOM files, safe Python virtualenv & Rust/Maven/C# compiled artifact detection (`target/debug`, `obj/Debug`, `.NET bin/Debug` while preserving `src/env/`, `src/build/`, `src/target/`, `tools/bin/`), Windows/macOS case-insensitive resolution fallback, `maxFiles`-safe changed file retention, and zero-Git-spawn degradation in non-Git folders.
- **Dedicated Bilingual Docs & Transparent Platform Testing Disclaimer (`docs/`)**:
  - Separate English (`.md`) and Simplified Chinese (`.zh-CN.md`) documentation suites covering [Scope, Strengths & Limitations](./docs/SCOPE_AND_LIMITATIONS.md) and [Platform Testing Status & Compatibility Disclaimer](./docs/PLATFORM_TESTING_DISCLAIMER.md) (explicitly disclosing Windows-only physical testing and advising caution on non-Windows hosts).
- **Millisecond Agent Time Machine (`SnapshotEngine` + Async `PreToolUse` / `PostToolUse` Hooks)**:
  - Uses non-blocking async stdin streaming to eliminate macOS/Linux `EAGAIN` pipe errors and keep the 3.5s fail-open watchdog live, paired with serialized lockfile contention handling for parallel agent edits.
  - Enforces 3-way human-edit conflict gating, mandatory Undo-of-Undo `pre_rollback_backup`, single-file (`onlyPaths`) and full-turn restore, canonical empty-dir pruning, POSIX executable mode preservation (`0755`), and strictly human-only rollback (`visibility: ["app"]`).
- **Interactive MCP App Workbench UI (`src/ui/`)**:
  - Strict `default-src 'none'` CSP single-file React + inline SVG blast-radius graph, collapsible directory tree, native `fileView` jump with `-32601` Pointer-Capture resizable split inline preview, `updateModelContext()` context pills, live host theme synchronization, plugin-isolated `EN / 中文` toggle, out-of-order workspace switch guard, and latency diagnostics probe.
