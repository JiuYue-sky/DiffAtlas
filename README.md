# DiffAtlas — Visual Diff Impact Graph & Agent Time Machine for Google Antigravity (`agy`)

**Language / 语言**: **English** | [简体中文](./README.zh-CN.md)

![Version](https://img.shields.io/badge/version-v0.2.1-blue)
![Platform](https://img.shields.io/badge/platform-Windows_%7C_macOS_%7C_Linux-0078D6)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20_LTS-339933)
![License](https://img.shields.io/badge/license-MIT-green)

> **DiffAtlas** is a cross-platform, zero-native-compilation **native MCP App plugin for Google Antigravity (`agy`)**, and also works with any standard MCP client.
>
> It answers one question with a deterministic **multi-language change impact graph**: *if I change A, will the untouched B break?* And it adds an **Agent Time Machine** so you can roll back precisely to any step after an AI rewrote code in bulk.

> [!IMPORTANT]
> **Cross-platform testing disclaimer**: Only **Windows 10/11** has been verified on real hardware by the author. macOS and Linux/WSL have code-level adaptation plus automated tests only — **no manual hardware testing**. Use with caution on non-Windows hosts; see the [Platform Testing Disclaimer](./docs/PLATFORM_TESTING_DISCLAIMER.md).

---

## What you can use it for

| Scenario | The real problem | How DiffAtlas solves it |
| :--- | :--- | :--- |
| **Reviewing AI edits across many files** | One turn touches 5–20 files; linear red/green diffs hide what else gets affected | Sidebar draws **Changed → 1-hop → 2-hop → recommended tests**, with `file:line` evidence on every edge |
| **What-If before a refactor** | Touching a shared function feels risky — one change can ripple everywhere | Run **Simulate Impact** first, inspect downstream callers, then one-click attach the blast radius to your next turn's context |
| **Undo between two commits** | The agent went off track before you committed, and you hand-edited a few files in between | Automatic pre-edit snapshots; roll back a single file or a whole agent turn. Rollback is **human-exclusive** |
| **Bootstrapping a new agy plugin** | You want a 3D viewer or DB explorer but must clear sandbox pitfalls from scratch | Reuse the generic `src/kit/` suite (sandbox, circuit breaker, chunked streaming, self-audit gates) |

> DiffAtlas **does not replace Git**, and **does not replace the compiler / LSP**. It only fills the gap of *AI edits code in bulk → human sees the blast radius → safe trial and rollback*.

---

## Core capabilities

**1. Deterministic 1–2 hop multi-language impact graph**
- Pure TypeScript + WASM parsing — **no `node-gyp`, no native compilation**, works out of the box on all three platforms
- Covers **TS/JS, Vue/Svelte/Astro, Python, Go, Rust, C/C++, Java/Kotlin, C#** — eight language families
- Honors enclosing & nested `.gitignore` (including subproject scans inside monorepos), Python virtualenvs, `tsconfig` project references, `go.mod replace`, Cargo workspaces and other real-world structures
- Every dependency edge carries `file:line` evidence; dynamic loading and wildcard imports are explicitly flagged **low confidence** instead of pretending certainty
- In headless environments (CLI / standard MCP clients) it degrades gracefully into a Markdown evidence report

**2. Native Antigravity interaction loop**
- One-click `fileView` jump to source; unsupported hosts fall back to an inline read-only preview
- Attach selected files or an entire blast radius to the conversation context pill via `updateModelContext()`
- Live host light/dark theme sync, with an isolated `EN / 中文` toggle inside the plugin that never disturbs the host UI

**3. Millisecond Agent Time Machine**
- `PreToolUse` / `PostToolUse` async snapshots, SHA-256 content-addressed deduplication, never blocks the agent loop
- 3-way hash comparison before rollback — manual edits are detected and blocked until confirmed
- Mandatory backup before every rollback (Undo-of-Undo); rollback tools are **completely invisible** to the model

---

## Quick Start

**Requirements**: **Node.js ≥ 20 LTS** only. No Python, Docker or `node-gyp` needed.

**Option A: one-command install via the Antigravity CLI (`agy`)**

> `agy` is Google's official **Antigravity command-line client** (terminal version). It is independent of the desktop app and must be installed separately. It ships a plugin installer that pulls plugins directly from a GitHub repository.

```bash
# 1) Install the Antigravity CLI (once)
#    Windows PowerShell:
irm https://antigravity.google/cli/install.ps1 | iex
#    macOS / Linux:
curl -fsSL https://antigravity.google/cli/install.sh | bash

# 2) Verify
agy --version

# 3) Install the DiffAtlas plugin
agy plugin install https://github.com/JiuYue-sky/DiffAtlas
agy plugin list
```

The plugin is installed to `~/.gemini/config/plugins/diffatlas/` by default, available in every workspace and in the left-hand `global` sidebar.

**Option B: Release bundle (no CLI needed)**
Download `diffatlas-plugin-v0.2.1.zip` (Windows) or `.tar.gz` (macOS/Linux), verify the `.sha256`, then drop the extracted `diffatlas/` into `~/.gemini/config/plugins/` and confirm it under **Customizations > Installed**.

**Option C: build from source (developers)**
```bash
git clone https://github.com/JiuYue-sky/DiffAtlas.git
cd DiffAtlas && npm install && npm run verify
```
`npm run verify` runs four gates: type checking, single-file UI bundling, the full Vitest suite, and a cleanroom self-audit.

---

## Boundaries

- **File-level, not compiler-level**: the impact graph is static-analysis based; exact type checking and symbol renaming stay with the compiler / LSP
- **The Time Machine only covers file-editing tools** (`write_file` / `edit_file` / `replace_file_content`); changes made by terminal commands are not snapshotted
- **Very large monorepos**: scans enforce a strict **20,000-file** ceiling (`DIFFATLAS_MAX_FILES`) and scan deadline (`DIFFATLAS_TOOL_TIMEOUT_MS`); open individual sub-packages via `workspacePath` instead of scanning an entire monorepo in one shot

Full scope and known limitations: [SCOPE_AND_LIMITATIONS](./docs/SCOPE_AND_LIMITATIONS.md)

---

## More documentation

| Document | Contents |
| :--- | :--- |
| [Architecture & Ecosystem](./docs/ARCHITECTURE_AND_ECOSYSTEM.md) | The five agy extension pillars, the `src/kit/` reuse blueprint, surface compatibility matrix |
| [Installation & Compatibility](./docs/INSTALLATION_AND_COMPATIBILITY.md) | Windows/macOS/Linux install and troubleshooting |
| [Release & Updating](./docs/RELEASE_AND_UPDATING_GUIDE.md) | Upgrade paths, release workflow, marketplace listing |
| [Third-Party Notices](./docs/THIRD_PARTY_NOTICES.md) | Open-source component license registry |
| [SECURITY](./SECURITY.md) · [CONTRIBUTING](./CONTRIBUTING.md) · [CHANGELOG](./CHANGELOG.md) · [NOTICE](./NOTICE.md) | Security boundary · contribution guide · changelog · compliance notice |

Feedback: [GitHub Issues](https://github.com/JiuYue-sky/DiffAtlas/issues) or `jiuyue200712@gmail.com`

---

## Privacy & License

- **100% local and offline, zero telemetry**: no external network requests, no CDN assets (strict `default-src 'none'`), all state stored in `${PLUGIN_DATA}`
- Open source under the **[MIT License](./LICENSE)**; third-party dependencies and affiliation notes in [NOTICE.md](./NOTICE.md)
