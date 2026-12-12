# DiffAtlas — 面向 Google Antigravity（`agy`）生态的可视化变更影响图与 Agent 时光机

**语言 / Language**：**简体中文** | [English](./README.md)

![Version](https://img.shields.io/badge/version-v0.2.1-blue)
![Platform](https://img.shields.io/badge/platform-Windows_%7C_macOS_%7C_Linux-0078D6)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20_LTS-339933)
![License](https://img.shields.io/badge/license-MIT-green)

> **DiffAtlas** 是一个跨平台、零原生编译依赖的 **Google Antigravity（`agy`）原生 MCP App 插件**，同时兼容任意标准 MCP 客户端。
>
> 它用一张确定性的**多语言变更影响图**告诉你「改了 A 会不会把没动的 B 搞挂」，再用一套 **Agent 时光机**让你在 AI 批量改代码后精确回滚到任意一步。

> [!IMPORTANT]
> **跨平台实机测试声明**：目前只有 **Windows 10/11** 经过作者实机验证。macOS 与 Linux/WSL 仅完成代码级适配与自动化测试，**未经实机人工测试**。非 Windows 宿主机请谨慎使用，详见 [平台测试免责声明](./docs/PLATFORM_TESTING_DISCLAIMER.zh-CN.md)。

---

## 它能干什么

| 场景 | 痛点 | DiffAtlas 的做法 |
| :--- | :--- | :--- |
| **AI 改完一堆文件后的审查** | 一轮改了 5–20 个文件，红绿 Diff 看不出谁会被波及 | 侧边栏画出 **直接改动 → 1 跳 → 2 跳波及 → 建议测试**，每条边带 `文件:行号` 证据 |
| **重构前的 What-If 预演** | 动公共函数心里没底，怕牵一发动全身 | 先点「预演影响」看下游波及面，再一键把波及模块挂进下一轮对话上下文 |
| **两次 commit 之间的后悔药** | AI 改走偏了还没提交，中间你又手工改过几个文件 | AI 每次编辑前自动留快照，可按单文件或整轮回滚；回滚权限**人类独占** |
| **孵化新的 agy 插件** | 想做 3D 查看器、DB 浏览器却要从零踩沙箱的坑 | 复用 `src/kit/` 通用套件（沙箱、熔断、分片传输、自检门禁） |

> DiffAtlas **不替代 Git**，也**不替代编译器 / LSP**。它只补「AI 批量改代码 → 人类看清影响面 → 安全试错与单点回滚」这一段。

---

## 核心特性

**1. 确定性 1～2 跳多语言影响图谱**
- 纯 TypeScript + WASM 解析，**零 `node-gyp`、零原生编译**，三平台开箱即用
- 覆盖 **TS/JS、Vue/Svelte/Astro、Python、Go、Rust、C/C++、Java/Kotlin、C#** 八大语言家族
- 尊重上层仓库与嵌套 `.gitignore`（子包扫描自动继承）、Python 虚拟环境、`tsconfig` 多项目引用、`go.mod replace`、Cargo 工作区等真实工程结构
- 每条依赖边都带 `file:line` 证据；动态加载与通配导入显式标为**低置信度**，不装作确定
- 无 UI 环境下（CLI / 标准 MCP 客户端）自动降级为 Markdown 证据报告

**2. 原生 Antigravity 交互闭环**
- 一键 `fileView` 源码跳转；不支持的宿主自动降级为内联只读预览
- 把勾选文件或整片波及面通过 `updateModelContext()` 挂进对话胶囊
- 实时同步宿主亮/暗主题，插件内独立 `EN / 中文` 切换，不干扰宿主界面

**3. 毫秒级 Agent 时光机**
- `PreToolUse` / `PostToolUse` 异步快照，SHA-256 内容寻址去重，永不卡住 Agent 主循环
- 回滚前比对三方哈希，检测到人工修改自动拦截并要求确认
- 每次回滚前强制备份（Undo-of-Undo）；回滚工具对大模型**完全不可见**

---

## 快速开始

**环境要求**：只需 **Node.js ≥ 20 LTS**。不需要 Python、Docker 或 `node-gyp`。

**方式一：agy 一键安装（需先安装 Antigravity CLI）**

> `agy` 是 Google 官方的 **Antigravity 命令行客户端**（Terminal 版），和桌面 App 相互独立、需单独安装。它自带插件安装器，可直接从 GitHub 仓库拉取插件。

```bash
# 1) 安装 Antigravity CLI（只需一次）
#    Windows PowerShell：
irm https://antigravity.google/cli/install.ps1 | iex
#    macOS / Linux：
curl -fsSL https://antigravity.google/cli/install.sh | bash

# 2) 验证安装
agy --version

# 3) 安装 DiffAtlas 插件
agy plugin install https://github.com/JiuYue-sky/DiffAtlas
agy plugin list
```

插件默认装到 `~/.gemini/config/plugins/diffatlas/`，所有工作区与左侧全局栏都能唤起。

**方式二：Release 离线包（不依赖 CLI）**
下载 `diffatlas-plugin-v0.2.1.zip`（Windows）或 `.tar.gz`（macOS/Linux），校验 `.sha256` 后，把解压出的 `diffatlas/` 放进 `~/.gemini/config/plugins/`，再到 **Customizations > Installed** 确认就绪。

**方式三：源码构建（开发者）**
```bash
git clone https://github.com/JiuYue-sky/DiffAtlas.git
cd DiffAtlas && npm install && npm run verify
```
`npm run verify` 会跑类型检查、单文件 UI 打包、Vitest 全量测试和洁净室自检四道门禁。

---

## 适用边界

- **文件级而非编译器级**：影响图基于静态解析，精确类型检查与符号重命名仍交给编译器 / LSP 完成
- **时光机只覆盖文件编辑类工具**（`write_file` / `edit_file` / `replace_file_content`），终端命令的改动不纳入快照
- **超大 Monorepo**：默认执行 **20,000 文件**硬上限（`DIFFATLAS_MAX_FILES`）与扫描超时熔断（`DIFFATLAS_TOOL_TIMEOUT_MS`），建议将 `workspacePath` 指向具体子包目录分别打开

完整适用范围与已知不足：[SCOPE_AND_LIMITATIONS](./docs/SCOPE_AND_LIMITATIONS.zh-CN.md)

---

## 更多文档

| 文档 | 内容 |
| :--- | :--- |
| [架构与生态扩展](./docs/ARCHITECTURE_AND_ECOSYSTEM.zh-CN.md) | agy 五大扩展支柱、`src/kit/` 复用蓝图、载体兼容矩阵 |
| [安装与兼容](./docs/INSTALLATION_AND_COMPATIBILITY.zh-CN.md) | Windows/macOS/Linux 安装与排错 |
| [发布与升级](./docs/RELEASE_AND_UPDATING_GUIDE.zh-CN.md) | 升级方式、发版流程、市场上架 |
| [第三方声明](./docs/THIRD_PARTY_NOTICES.zh-CN.md) | 开源组件许可登记 |
| [SECURITY](./SECURITY.md) · [CONTRIBUTING](./CONTRIBUTING.md) · [CHANGELOG](./CHANGELOG.md) · [NOTICE](./NOTICE.md) | 安全边界 · 贡献指南 · 变更日志 · 合规声明 |

问题反馈：[GitHub Issues](https://github.com/JiuYue-sky/DiffAtlas/issues) 或 `jiuyue200712@gmail.com`

---

## 隐私与协议

- **100% 本地离线、零遥测**：无外部网络请求、无 CDN 外链（严格 `default-src 'none'`），所有状态只存 `${PLUGIN_DATA}`
- 基于 **[MIT License](./LICENSE)** 开源，第三方依赖与关联说明见 [NOTICE.md](./NOTICE.md)
