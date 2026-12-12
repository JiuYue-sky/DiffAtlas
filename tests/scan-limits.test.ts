import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn, setTimeout as wait } from 'node:timers/promises';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImpactAnalyzer } from '../src/core/impact-analyzer.js';
import { inspectWorkspaceFiles } from '../src/core/git-workspace.js';
import { runCommandSafe } from '../src/kit/process-guard.js';
import { createDiffAtlasServer } from '../src/server/index.js';
import { getUiStrings } from '../src/ui/i18n.js';

const scanTools = ['app_analyze_impact', 'analyze_diff_impact', 'open_workbench', 'app_get_workbench_state'];

describe('Bounded workspace scans', () => {
  let root: string;
  let ws: string;
  let client: Client;
  let server: ReturnType<typeof createDiffAtlasServer> | undefined;
  const write = (file: string, text = '') => fs.writeFileSync(path.join(ws, file), text);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'da-limits-'));
    ws = path.join(root, 'project');
    fs.mkdirSync(ws);
    write('base.ts', 'export const a = 1;');
    write('consumer.ts', "import './base.js';");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client?.close();
    await server?.shell.server.close();
    server = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function connect(env: NodeJS.ProcessEnv) {
    server = createDiffAtlasServer({
      argv: [], env: { PLUGIN_DATA: path.join(root, 'data'), ...env }, fallbackRoot: root,
    });
    client = new Client({ name: 'scan-test', version: '1' });
    const [toClient, toServer] = InMemoryTransport.createLinkedPair();
    await server.shell.server.connect(toClient);
    await client.connect(toServer);
    return server;
  }

  function call(name: string, signal?: AbortSignal) {
    return client.callTool({ name, arguments: { workspacePath: ws, targetFiles: ['base.ts'] } }, { signal });
  }

  it('rejects eligible files beyond the configured budget before parsing, on all entrypoints', async () => {
    await connect({ DIFFATLAS_MAX_FILES: '2' });
    write('extra.md');
    const reads = vi.spyOn(fs.promises, 'readFile');
    for (const name of scanTools) {
      const result = await call(name);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        code: 'WORKSPACE_TOO_LARGE', observed: { filesAtLeast: 3, maxFiles: 2 },
        suggestion: expect.stringContaining('workspacePath'),
      });
      expect(result.structuredContent).not.toHaveProperty('impact');
      const text = result.content?.find((item) => item.type === 'text')?.text ?? '';
      expect(text).toContain('workspacePath');
      expect(getUiStrings('zh-CN').notice(text)).toMatch(/2.*子项目/);
    }
    expect(reads.mock.calls.some(([p]) => String(p).endsWith('.ts'))).toBe(false);
    fs.unlinkSync(path.join(ws, 'extra.md'));
    write('.env');
    fs.mkdirSync(path.join(ws, 'node_modules'));
    write('node_modules/extra.ts');
    const retry = await call('open_workbench');
    expect(retry.structuredContent).toMatchObject({
      impact: { totalIndexedCodeFiles: 2, directImpactedFiles: ['consumer.ts'] },
    });
  });

  it('includes deleted tracked files in the budget and scopes Git status to the selected package', async () => {
    const git = async (...args: string[]) => {
      const result = await runCommandSafe('git', args, { cwd: root });
      expect(result.exitCode, result.stderr).toBe(0);
    };
    write('gone.ts', 'export const value = 1;');
    await git('init', '-q');
    await git('add', 'project');
    fs.unlinkSync(path.join(ws, 'gone.ts'));
    fs.writeFileSync(path.join(root, 'sibling.ts'), '');
    await connect({ DIFFATLAS_MAX_FILES: '2' });
    expect((await call('analyze_diff_impact')).structuredContent).toMatchObject({
      code: 'WORKSPACE_TOO_LARGE', observed: { filesAtLeast: 3 },
    });
    write('gone.ts', 'export const value = 1;');
    fs.unlinkSync(path.join(ws, 'consumer.ts'));
    await git('rm', '--cached', '-f', 'project/consumer.ts');
    expect((await call('open_workbench')).structuredContent).toMatchObject({
      workspace: { totalFilesScanned: 2, changedFilesCount: 2 },
    });
  });

  it.each(scanTools)('honors a scan timeout for %s and does not reuse timed-out work', async (name) => {
    const instance = await connect({ DIFFATLAS_TOOL_TIMEOUT_MS: '100' });
    const analyze = instance.impactAnalyzer.analyzeImpact.bind(instance.impactAnalyzer);
    let scanSignal: AbortSignal | undefined;
    vi.spyOn(instance.impactAnalyzer, 'analyzeImpact').mockImplementationOnce(async (dir, options) => {
      scanSignal = options?.signal;
      await wait(180);
      return analyze(dir, options);
    });
    const response = await call(name);
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({
      code: 'SCAN_TIMEOUT', observed: { timeoutMs: 100, elapsedMs: expect.any(Number) },
      suggestion: expect.stringContaining('workspacePath'),
    });
    const text = response.content?.find((item) => item.type === 'text')?.text ?? '';
    expect(text).toContain('DIFFATLAS_TOOL_TIMEOUT_MS');
    expect(getUiStrings('zh-CN').notice(text)).toMatch(/超时.*子项目/);
    expect(scanSignal?.aborted).toBe(true);
    write('new.ts', "import './base.js';");
    const retry = await call('app_get_workbench_state');
    expect(retry.structuredContent).toMatchObject({
      impact: { totalIndexedCodeFiles: 3 }, serverTiming: { cacheHit: false },
    });
    await wait(110);
    expect((await call('app_get_workbench_state')).structuredContent).toMatchObject({
      impact: { totalIndexedCodeFiles: 3 }, serverTiming: { cacheHit: true },
    });
  });

  it('ignores invalid timeout and count overrides instead of tripping an immediate timer', async () => {
    await connect({ DIFFATLAS_TOOL_TIMEOUT_MS: '99999999999999', DIFFATLAS_MAX_FILES: '1file' });
    expect((await call('app_analyze_impact')).structuredContent).toMatchObject({
      impact: { totalIndexedCodeFiles: 2 },
    });
  });

  it.each([true, false])('lets the app wait past a configured server deadline (prewarm %s)', async (warm) => {
    const instance = await connect({
      DIFFATLAS_TOOL_TIMEOUT_MS: '60000', DIFFATLAS_APP_HTML: path.resolve('src/ui/app.html'),
    });
    if (warm) await instance.prewarm();
    const resource = await client.readResource({ uri: 'ui://diffatlas/app.html' });
    const content = resource.contents[0];
    const html = content && 'text' in content ? content.text : '';
    const timeout = /name="diffatlas-scan-request-ms" content="(\d+)"/.exec(html)?.[1];
    expect(Number(timeout)).toBeGreaterThan(60_000);
  });

  it('keeps a joined scan alive for another caller when one MCP client request is cancelled', async () => {
    const instance = await connect({});
    const controller = new AbortController();
    const analyze = instance.impactAnalyzer.analyzeImpact.bind(instance.impactAnalyzer);
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const scans = vi.spyOn(instance.impactAnalyzer, 'analyzeImpact').mockImplementationOnce(async (...args) => {
      started();
      await gate;
      return analyze(...args);
    });
    const first = call('open_workbench', controller.signal);
    await entered;
    const second = call('app_get_workbench_state');
    await nextTurn();
    controller.abort();
    await expect(first).rejects.toThrow();
    await nextTurn();
    release();
    expect((await second).structuredContent).toMatchObject({ impact: { totalIndexedCodeFiles: 2 } });
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it('propagates cancellation from the final MCP waiter to its scan', async () => {
    const instance = await connect({});
    const controller = new AbortController();
    const analyze = instance.impactAnalyzer.analyzeImpact.bind(instance.impactAnalyzer);
    let started!: (value: AbortSignal | undefined) => void;
    let release!: () => void;
    const entered = new Promise<AbortSignal | undefined>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(instance.impactAnalyzer, 'analyzeImpact').mockImplementationOnce(async (...args) => {
      started(args[1]?.signal);
      await gate;
      return analyze(...args);
    });
    const pending = call('open_workbench', controller.signal);
    const signal = await entered;
    controller.abort();
    await expect(pending).rejects.toThrow();
    await nextTurn();
    release();
    await nextTurn();
    expect(signal?.aborted).toBe(true);
  });

  it('stops before starting additional source reads and never commits a partial parse cache', async () => {
    for (let i = 0; i < 24; i++) write('mod' + i + '.ts');
    const analyzer = new ImpactAnalyzer();
    const controller = new AbortController();
    const reason = new Error('cancel during reads');
    const readFile = fs.promises.readFile;
    let reads = 0;
    vi.spyOn(fs.promises, 'readFile').mockImplementation(async (...args) => {
      const result = await readFile(...args);
      if (++reads === 6) controller.abort(reason);
      return result;
    });
    await expect(analyzer.analyzeImpact(ws, { signal: controller.signal })).rejects.toBe(reason);
    await wait(25);
    expect(reads).toBeLessThan(26);
    reads = 0;
    expect((await analyzer.analyzeImpact(ws)).totalIndexedCodeFiles).toBe(26);
    expect(reads).toBe(26);
  });

  it('lets cancellation interrupt enumeration before any source parsing', async () => {
    for (let i = 0; i < 200; i++) write('n' + i + '.txt');
    const controller = new AbortController();
    const reason = new Error('cancel enumeration');
    setImmediate(() => controller.abort(reason));
    await expect(inspectWorkspaceFiles(ws, 500, { signal: controller.signal })).rejects.toBe(reason);
  });

  it('bounds warning work on warm scans with many unresolved imports', async () => {
    const source = Array.from({ length: 120 }, (_, i) => "import './missing" + i + ".js';").join('\n');
    for (let i = 0; i < 300; i++) write('src' + i + '.ts', source);
    const analyzer = new ImpactAnalyzer();
    const precomputedWorkspace = await inspectWorkspaceFiles(ws);
    await analyzer.analyzeImpact(ws, { precomputedWorkspace, targetFiles: ['base.ts'] });
    const result = await analyzer.analyzeImpact(ws, { precomputedWorkspace });
    expect(result.lowConfidenceWarnings).toHaveLength(40);
    expect(result.lowConfidenceWarnings[39]).toMatchObject({ sourceFile: 'src0.ts', line: 40 });
    // Only the 40 visible warnings should be collected, even with 36,000 unresolved edges.
    expect(result.scanDurationMs).toBeLessThan(1_000);
  });

  it('keeps exact import lines without rescanning the file prefix for every import', async () => {
    write('consumer.ts', "const dep = require('./base.js');\r\n" +
      "import 'external-test-module';\r\n".repeat(12_000) + "import './base.js';\r\n");
    const result = await new ImpactAnalyzer().analyzeImpact(ws, { targetFiles: ['base.ts'] });
    expect(result.edges.map(({ line }) => line)).toEqual([1, 12_002]);
    expect(result.scanDurationMs).toBeLessThan(1_000);
  });

  it('terminates a running subprocess on scan cancellation', async () => {
    const controller = new AbortController();
    const reason = new Error('cancel child');
    const marker = path.join(root, 'orphan.txt');
    const pending = runCommandSafe(process.execPath, [
      '-e', 'setTimeout(() => require("fs").writeFileSync(process.argv[1], "oops"), 300)', marker,
    ], { signal: controller.signal });
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    await wait(450);
    expect(fs.existsSync(marker)).toBe(false);
  });
});
