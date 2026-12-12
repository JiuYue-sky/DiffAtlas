import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { z } from 'zod';
import { McpPluginShell } from '../kit/mcp-shell.js';
import { withTimeoutCircuitBreaker } from '../kit/process-guard.js';
import { PathGuard, fromFileUri, toPosixPath } from '../kit/path-guard.js';
import { getSingleFileUnifiedDiff, inspectWorkspaceFiles } from '../core/git-workspace.js';
import { ImpactAnalyzer, formatImpactReportMarkdown } from '../core/impact-analyzer.js';
import { SnapshotEngine } from '../core/snapshot-engine.js';
import { scanBudget, scanTimeoutError } from '../core/scan-budget.js';
import { DIFFATLAS_IDENTITY } from '../shared/identity.js';
import { serveImpactJobs, StdioImpactAnalyzer } from './impact-worker.js';

function detectWorkspaceFromPluginRoot(pluginRoot: string): string | null {
  // Matches `<workspace>/.agents/plugins/<dir>` (or `.agent`, `_agents`, `_agent`)
  const posix = toPosixPath(pluginRoot);
  const match = /^(.+)\/(?:\.agents?|_agents?)\/plugins\/[^/]+\/?$/.exec(posix);
  if (!match?.[1]) return null;
  const candidate = path.resolve(match[1]);
  return fs.existsSync(candidate) && fs.statSync(candidate).isDirectory() ? candidate : null;
}

function isSameDirectory(a: string, b: string): boolean {
  const na = toPosixPath(path.resolve(a));
  const nb = toPosixPath(path.resolve(b));
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

interface ComputedWorkspaceBundle {
  workspaceFull: Awaited<ReturnType<typeof inspectWorkspaceFiles>>;
  impact: Awaited<ReturnType<ImpactAnalyzer['analyzeImpact']>>;
  checkpointsFull: ReturnType<SnapshotEngine['listCheckpoints']>;
  scanMs: number;
  impactMs: number;
  checkpointsMs: number;
  computedAtMs: number;
}

interface InFlightScan {
  controller: AbortController;
  promise: Promise<ComputedWorkspaceBundle>;
  waiters: number;
}

// Each MCP request has its own deadline. A shared scan lives until its last
// interested caller leaves, even if the caller that started it timed out.
async function joinScan(scan: InFlightScan, signal: AbortSignal): Promise<ComputedWorkspaceBundle> {
  scan.waiters++;
  const leave = () => {
    if (--scan.waiters === 0) scan.controller.abort();
  };
  signal.addEventListener('abort', leave, { once: true });
  try {
    const result = await scan.promise;
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', leave);
    if (!signal.aborted) scan.waiters--;
  }
}

export function createDiffAtlasServer(options?: {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  fallbackRoot?: string;
  impactAnalyzer?: ImpactAnalyzer;
}): {
  shell: McpPluginShell;
  snapshotEngine: SnapshotEngine;
  impactAnalyzer: ImpactAnalyzer;
  prewarm: () => Promise<void>;
} {
  const budget = scanBudget(options?.env ?? process.env);
  const scanDeadline = { timeoutMs: budget.timeoutMs, timeoutError: scanTimeoutError };
  // Give the app time to receive the actionable error before its own request times out.
  const appRequestMs = (budget.timeoutMs ?? 8_000) + 2_000;
  const shell = new McpPluginShell(DIFFATLAS_IDENTITY, {
    ...options,
    renderUiHtml: (html) => html.replace('__DIFFATLAS_SCAN_REQUEST_MS__', String(appRequestMs)),
  });
  const snapshotEngine = new SnapshotEngine(shell.paths.dataDir, shell.paths.auditLogPath);
  const impactAnalyzer = options?.impactAnalyzer ?? new ImpactAnalyzer();

  const inFlightScans = new Map<string, InFlightScan>();
  const warmScanCache = new Map<string, ComputedWorkspaceBundle>();
  const WARM_CACHE_TTL_MS = 2_500;

  const workspaceInstallRoot = detectWorkspaceFromPluginRoot(shell.paths.pluginRoot);
  const isGlobalInstall = /(?:^|\/)\.gemini\/config\/plugins\/[^/]+\/?$/i.test(toPosixPath(shell.paths.pluginRoot));
  const injectedPluginRoot = (options?.env ?? process.env).PLUGIN_ROOT;
  const hostLaunchedPlugin = isGlobalInstall || Boolean(injectedPluginRoot && isSameDirectory(injectedPluginRoot, shell.paths.pluginRoot));

  const queryHostWorkspacePaths = async (signal?: AbortSignal): Promise<string[]> => {
    if (!shell.server.server.getClientCapabilities()?.roots) return [];
    const paths: string[] = [];
    try {
      const { roots } = await shell.server.server.listRoots(undefined, { timeout: 500, signal });
      for (const { uri } of roots) {
        const candidate = fromFileUri(uri);
        if (!candidate) continue;
        try {
          const { workspaceRoot } = new PathGuard(candidate);
          if (!paths.some((p) => isSameDirectory(p, workspaceRoot))) paths.push(workspaceRoot);
        } catch {
          // A stale or inaccessible root does not invalidate its siblings.
        }
      }
    } catch {
      // A client can advertise roots but omit, reject or time out on this request.
    }
    return paths;
  };

  const resolveActiveWorkspace = async (explicitWorkspace?: string, signal?: AbortSignal) => {
    const hostWorkspacePaths = explicitWorkspace === undefined ? await queryHostWorkspacePaths(signal) : [];
    signal?.throwIfAborted();
    let candidate: string | null;
    if (explicitWorkspace !== undefined) {
      candidate = fromFileUri(explicitWorkspace.trim()) ?? explicitWorkspace.trim();
      if (hostLaunchedPlugin && !path.isAbsolute(candidate)) {
        throw new Error('Select a workspace using its absolute directory path.');
      }
    } else if (hostWorkspacePaths.length) {
      candidate = hostWorkspacePaths.length === 1 ? hostWorkspacePaths[0]! : null;
    } else if (workspaceInstallRoot) {
      candidate = workspaceInstallRoot;
    } else {
      // A standalone CLI starts in its target workspace. Hosted processes may start anywhere.
      const cwd = process.cwd();
      const standalone = !hostLaunchedPlugin && !shell.server.server.getClientCapabilities()?.roots;
      candidate = standalone && !isSameDirectory(cwd, shell.paths.pluginRoot) ? cwd : null;
    }
    const activeWorkspace = candidate === null ? null : new PathGuard(candidate).workspaceRoot;
    if (activeWorkspace) shell.stateStore.recordRecentTarget(activeWorkspace, 'workspace');
    return { activeWorkspace, hostWorkspacePaths };
  };

  shell.setDefaultWorkspaceResolver(async () => (await resolveActiveWorkspace()).activeWorkspace);

  const getOrComputeWorkspaceBundle = async (
    activeWorkspace: string,
    caller: AbortSignal,
    targetFiles?: readonly string[],
    forceRefresh = false,
  ): Promise<{ bundle: ComputedWorkspaceBundle; cacheHit: boolean }> => {
    caller.throwIfAborted();
    const cacheKey = JSON.stringify([activeWorkspace, targetFiles ?? []]);
    if (!forceRefresh) {
      const existingInFlight = inFlightScans.get(cacheKey);
      if (existingInFlight && !existingInFlight.controller.signal.aborted) {
        return { bundle: await joinScan(existingInFlight, caller), cacheHit: true };
      }
      const cached = warmScanCache.get(cacheKey);
      if (cached && Date.now() - cached.computedAtMs <= WARM_CACHE_TTL_MS) {
        return { bundle: cached, cacheHit: true };
      }
    } else {
      warmScanCache.delete(cacheKey);
    }

    const controller = new AbortController();
    const { signal } = controller;
    const compute = async (): Promise<ComputedWorkspaceBundle> => {
      const tScan0 = performance.now();
      const workspaceFull = await inspectWorkspaceFiles(activeWorkspace, budget.maxFiles, { signal, strictLimit: true });
      const scanMs = Math.round((performance.now() - tScan0) * 100) / 100;

      const tImp0 = performance.now();
      const impact = await impactAnalyzer.analyzeImpact(activeWorkspace, {
        targetFiles,
        precomputedWorkspace: workspaceFull,
        maxFiles: budget.maxFiles,
        signal,
      });
      signal.throwIfAborted();
      const impactMs = Math.round((performance.now() - tImp0) * 100) / 100;

      const tCp0 = performance.now();
      const checkpointsFull = snapshotEngine.listCheckpoints(activeWorkspace);
      const checkpointsMs = Math.round((performance.now() - tCp0) * 100) / 100;

      const result: ComputedWorkspaceBundle = {
        workspaceFull,
        impact,
        checkpointsFull,
        scanMs,
        impactMs,
        checkpointsMs,
        computedAtMs: Date.now(),
      };
      return result;
    };

    const scan: InFlightScan = { controller, promise: compute(), waiters: 0 };
    scan.promise = scan.promise.then((bundle) => {
      signal.throwIfAborted();
      if (inFlightScans.get(cacheKey) === scan) {
        for (const [key, value] of warmScanCache) {
          if (Date.now() - value.computedAtMs > WARM_CACHE_TTL_MS) warmScanCache.delete(key);
        }
        warmScanCache.set(cacheKey, bundle);
      }
      return bundle;
    }).finally(() => {
      if (inFlightScans.get(cacheKey) === scan) inFlightScans.delete(cacheKey);
    });
    inFlightScans.set(cacheKey, scan);
    return { bundle: await joinScan(scan, caller), cacheHit: false };
  };

  const buildWorkbenchPayload = async (
    signal: AbortSignal,
    explicitWorkspace?: string,
    targetFiles?: readonly string[],
    forTrajectoryLean = false,
    forceRefresh = false,
  ) => {
    const tTotal0 = performance.now();
    const { activeWorkspace, hostWorkspacePaths } = await resolveActiveWorkspace(explicitWorkspace, signal);
    const resolveWsMs = Math.round((performance.now() - tTotal0) * 100) / 100;
    const recentWorkspaces = shell.stateStore.getRecentTargets();
    const preferences = shell.stateStore.getPreferences();

    if (!activeWorkspace) {
      return {
        summaryMarkdown:
          '### DiffAtlas Workbench\n\nNo active workspace selected yet. Pass `workspacePath` or select a recent workspace in the global view.',
        structuredContent: {
          serverVersion: DIFFATLAS_IDENTITY.version,
          workspace: null,
          workspaceRoot: null,
          hostWorkspacePaths: hostWorkspacePaths.map(toPosixPath),
          impact: null,
          checkpoints: [],
          recentWorkspaces,
          preferences,
          workspaceTruncated: false,
          serverTiming: {
            resolveWsMs,
            scanMs: 0,
            impactMs: 0,
            checkpointsMs: 0,
            totalMs: Math.round((performance.now() - tTotal0) * 100) / 100,
            cacheHit: false,
          },
          generatedAt: new Date().toISOString(),
        },
      };
    }

    const { bundle, cacheHit } = await getOrComputeWorkspaceBundle(activeWorkspace, signal, targetFiles, forceRefresh);
    const { workspaceFull, impact, checkpointsFull } = bundle;

    // Keep up to 600 files & 50 checkpoints (our full LRU cap!) in trajectory payload (~120 KiB << 768 KiB cap)
    // so normal workspaces NEVER trigger a redundant second `app_get_workbench_state` round-trip on open!
    const maxTrajFiles = 600;
    const maxTrajCps = 50;
    const workspaceTruncated = forTrajectoryLean && workspaceFull.files.length > maxTrajFiles;
    const checkpointsTruncated = forTrajectoryLean && checkpointsFull.length > maxTrajCps;
    const workspace = workspaceTruncated
      ? { ...workspaceFull, files: workspaceFull.files.slice(0, maxTrajFiles) }
      : workspaceFull;
    const checkpoints = checkpointsTruncated ? checkpointsFull.slice(0, maxTrajCps) : checkpointsFull;

    const summaryMarkdown = [
      formatImpactReportMarkdown(impact),
      `\n- **Time Machine Checkpoints**: ${checkpointsFull.length} recorded in \`PLUGIN_DATA\``,
    ].join('\n');

    return {
      summaryMarkdown,
      structuredContent: {
        serverVersion: DIFFATLAS_IDENTITY.version,
        workspace,
        workspaceRoot: workspace.workspaceRoot,
        ...(explicitWorkspace === undefined ? { hostWorkspacePaths: hostWorkspacePaths.map(toPosixPath) } : {}),
        impact,
        checkpoints,
        recentWorkspaces: shell.stateStore.getRecentTargets(),
        preferences: shell.stateStore.getPreferences(),
        workspaceTruncated: workspaceTruncated || checkpointsTruncated,
        serverTiming: {
          resolveWsMs,
          scanMs: bundle.scanMs,
          impactMs: bundle.impactMs,
          checkpointsMs: bundle.checkpointsMs,
          totalMs: Math.round((performance.now() - tTotal0) * 100) / 100,
          cacheHit,
        },
        generatedAt: new Date().toISOString(),
      },
    };
  };

  // 1. Primary UI Entrypoint (`aux_pane` + `global` + inline) — supports `{}` empty input!
  shell.registerUiTool({
    name: 'open_workbench',
    ...scanDeadline,
    title: 'DiffAtlas Workbench',
    description:
      'Open the DiffAtlas visual change review, file tree, deterministic dependency impact graph, native fileView launcher, context pill selector, and Time Machine rollback workbench.',
    inputSchema: z.object({
      workspacePath: z.string().optional().describe('Optional workspace root path; defaults to active workspace.'),
      targetFiles: z
        .array(z.string())
        .optional()
        .describe('Optional impact starting points. To narrow the scan, set workspacePath to a subproject.'),
    }),
    entrypoints: [
      { type: 'aux_pane', title: 'DiffAtlas' },
      { type: 'global', title: 'DiffAtlas' },
    ],
    handler: (args, _ctx, signal) => buildWorkbenchPayload(signal, args.workspacePath, args.targetFiles, true),
  });

  // 2. Dual-Surface Deterministic Impact Analyzer (GUI + Headless CLI Markdown fallback)
  shell.registerUiTool({
    name: 'analyze_diff_impact',
    ...scanDeadline,
    title: 'Analyze Diff Impact & Blast Radius',
    description:
      'Analyze deterministic file-level dependency blast radius (1-2 hops) across TS/JS, Vue/Svelte/Astro, Python, Go, Rust, C/C++, Java/Kotlin, and C#, citing exact file:line import evidence, low-confidence dynamic imports, and recommended tests.',
    inputSchema: z.object({
      workspacePath: z.string().optional().describe('Optional workspace root directory; defaults to active workspace.'),
      targetFiles: z
        .array(z.string())
        .optional()
        .describe('Optional starting files in place of Git changes. The scan still covers workspacePath.'),
    }),
    handler: async (args, _ctx, signal) => {
      const { activeWorkspace: ws } = await resolveActiveWorkspace(args.workspacePath, signal);
      if (!ws) {
        return {
          isError: true,
          summaryMarkdown: 'Error: No active workspace could be resolved. Pass `workspacePath`.',
          structuredContent: { error: 'No active workspace resolved.' },
        };
      }
      const impact = await impactAnalyzer.analyzeImpact(ws, { targetFiles: args.targetFiles, signal, maxFiles: budget.maxFiles });
      return {
        summaryMarkdown: formatImpactReportMarkdown(impact),
        structuredContent: {
          serverVersion: DIFFATLAS_IDENTITY.version,
          workspaceRoot: impact.workspaceRoot,
          impact,
          generatedAt: new Date().toISOString(),
        },
      };
    },
  });

  // 3. CLI & Model-visible checkpoint listing tool
  shell.registerUiTool({
    name: 'list_checkpoints',
    title: 'List Time Machine Checkpoints',
    description:
      'List local PreToolUse file snapshots available for human-confirmed rollback in the DiffAtlas workbench.',
    inputSchema: z.object({
      workspacePath: z.string().optional(),
    }),
    handler: async (args) => {
      const { activeWorkspace: ws } = await resolveActiveWorkspace(args.workspacePath);
      if (!ws) {
        return {
          summaryMarkdown: 'No active workspace found.',
          structuredContent: { workspaceRoot: null, checkpoints: [] },
        };
      }
      const checkpoints = snapshotEngine.listCheckpoints(ws);
      const lines =
        checkpoints.length === 0
          ? ['_No checkpoints recorded for this workspace yet._']
          : checkpoints.slice(0, 20).map(
              (cp) =>
                `- **\`${cp.id}\`** (${cp.kind === 'pre_rollback_backup' ? 'Safety Backup' : 'Agent Turn'}) — ${cp.label} · ${cp.files.length} file(s) · \`${cp.createdAt}\``,
            );
      return {
        summaryMarkdown: `### DiffAtlas Checkpoints (${checkpoints.length})\n\n${lines.join('\n')}\n\n> Rollback is human-exclusive via the DiffAtlas side-pane UI.`,
        structuredContent: {
          workspaceRoot: toPosixPath(ws),
          checkpoints,
        },
      };
    },
  });

  // 4. App-Only (`visibility: ["app"]`) refresh & workspace switch
  shell.registerAppOnlyTool({
    name: 'app_get_workbench_state',
    ...scanDeadline,
    title: 'Refresh Workbench State',
    description: 'App-only live state refresh for workspace files, git status, impact graph, and checkpoints.',
    inputSchema: z.object({
      workspacePath: z.string().optional(),
      targetFiles: z.array(z.string()).optional(),
      forceRefresh: z.boolean().optional(),
    }),
    handler: async (args, _ctx, signal) => {
      const payload = await buildWorkbenchPayload(signal, args.workspacePath, args.targetFiles, false, Boolean(args.forceRefresh));
      return payload.structuredContent;
    },
  });

  // 5. App-Only (`visibility: ["app"]`) interactive what-if impact analysis on selected files
  shell.registerAppOnlyTool({
    name: 'app_analyze_impact',
    ...scanDeadline,
    title: 'Analyze Impact Graph (App Only)',
    description: 'App-only deterministic impact calculation for arbitrary selected files or active git diff.',
    inputSchema: z.object({
      workspacePath: z.string(),
      targetFiles: z.array(z.string()).optional(),
    }),
    handler: async (args, _ctx, signal) => {
      const impact = await impactAnalyzer.analyzeImpact(args.workspacePath, {
        targetFiles: args.targetFiles, signal, maxFiles: budget.maxFiles,
      });
      return { impact, generatedAt: new Date().toISOString() };
    },
  });

  // 6. App-Only (`visibility: ["app"]`) unified diff preview
  shell.registerAppOnlyTool({
    name: 'app_get_file_diff',
    title: 'Get Single File Unified Diff',
    description: 'App-only unified git diff or read-only source preview guarded by PathGuard.',
    inputSchema: z.object({
      workspacePath: z.string(),
      relativePath: z.string(),
    }),
    handler: async (args) => await getSingleFileUnifiedDiff(args.workspacePath, args.relativePath),
  });

  // 7. App-Only (`visibility: ["app"]`) 3-way rollback conflict preview
  shell.registerAppOnlyTool({
    name: 'app_preview_rollback',
    title: 'Preview Checkpoint Rollback Plan',
    description: 'App-only 3-way conflict check before human rollback confirmation.',
    inputSchema: z.object({
      workspacePath: z.string(),
      checkpointId: z.string(),
      onlyPaths: z.array(z.string()).optional(),
    }),
    handler: (args) => {
      const preview = snapshotEngine.previewRollback(args.workspacePath, args.checkpointId, args.onlyPaths);
      if (!preview) {
        throw new Error(`Checkpoint "${args.checkpointId}" not found.`);
      }
      return preview;
    },
  });

  // 8. App-Only (`visibility: ["app"]`) Human-Exclusive Checkpoint Restore (with Undo-of-Undo backup!)
  shell.registerAppOnlyTool({
    name: 'app_restore_checkpoint',
    title: 'Restore Checkpoint (Human UI Only)',
    description:
      'Strictly App-only checkpoint restore with 3-way human-edit conflict gate and automatic Undo-of-Undo backup.',
    inputSchema: z.object({
      workspacePath: z.string(),
      checkpointId: z.string(),
      onlyPaths: z.array(z.string()).optional(),
      allowOverwriteConflicts: z.boolean().optional(),
      humanConfirmed: z.literal(true),
    }),
    handler: (args) => {
      const result = snapshotEngine.restoreCheckpoint(args.workspacePath, args.checkpointId, {
        onlyPaths: args.onlyPaths,
        allowOverwriteConflicts: args.allowOverwriteConflicts,
      });
      if (result.status === 'RESTORED') {
        warmScanCache.clear();
      }
      return result;
    },
  });

  /**
   * 100% passive local warm-up: pre-reads UI HTML + default workspace scan into RAM
   * WITHOUT emitting any unsolicited server-to-client JSON-RPC requests (`roots/list`)
   * and WITHOUT competing with Antigravity's initial `initialize` / `tools/list` registration!
   */
  const prewarm = async (): Promise<void> => {
    try {
      shell.prewarmUiHtml();
      if (workspaceInstallRoot) {
        const guard = new PathGuard(workspaceInstallRoot);
        await withTimeoutCircuitBreaker('prewarm', budget.timeoutMs ?? 8_000, (signal) =>
          getOrComputeWorkspaceBundle(guard.workspaceRoot, signal));
      }
    } catch {
      // Best-effort background warm-up; never throw
    }
  };

  return { shell, snapshotEngine, impactAnalyzer, prewarm };
}

// Entrypoint execution when invoked directly via `node dist/server/index.mjs` (handles symlinks & Windows casing)
function checkIsDirectEntry(): boolean {
  if (typeof process === 'undefined' || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  const argPath = process.argv[1];
  try {
    const resolvedUrl = pathToFileURL(fs.realpathSync.native(argPath)).href;
    if (resolvedUrl === import.meta.url) return true;
  } catch {
    // Fallback below if path does not exist or virtual
  }
  const lower = argPath.toLowerCase();
  return lower.endsWith('index.mjs') || lower.endsWith('index.ts');
}

if (!isMainThread && parentPort && workerData === 'diffatlas:impact') {
  serveImpactJobs(parentPort);
} else if (checkIsDirectEntry()) {
  const { shell, prewarm } = createDiffAtlasServer({
    impactAnalyzer: new StdioImpactAnalyzer(new URL(import.meta.url)),
  });
  shell
    .startStdio()
    .then(() => {
      // Wait 500ms so Antigravity finishes `initialize` + `tools/list` with zero contention, then passively prewarm RAM cache
      setTimeout(() => {
        void prewarm();
      }, 500).unref();
    })
    .catch((err) => {
      process.stderr.write(`[DiffAtlas MCP Fatal] ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
