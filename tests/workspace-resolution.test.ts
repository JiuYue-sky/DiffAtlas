import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiffAtlasServer } from '../src/server/index.js';
import { getUiStrings } from '../src/ui/i18n.js';
import { toPosixPath } from '../src/kit/path-guard.js';
import { enforceTrajectoryBudget } from '../src/kit/mcp-shell.js';

describe('MCP workspace selection', () => {
  let fixture: string;
  let globalInstall: string;
  let cwd: string;
  let project: string;
  let client: Client;

  function directory(relativePath: string): string {
    const result = path.join(fixture, relativePath);
    fs.mkdirSync(result, { recursive: true });
    return fs.realpathSync.native(result);
  }

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'diffatlas-selection-'));
    globalInstall = directory('.gemini/config/plugins/diffatlas');
    cwd = directory('launcher');
    project = directory('project');
    fs.writeFileSync(path.join(cwd, 'source.txt'), 'launcher');
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  });

  afterEach(async () => {
    await client?.close();
    vi.restoreAllMocks();
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  async function connect(pluginRoot: string, roots?: () => string[]) {
    const server = createDiffAtlasServer({
      argv: [], env: { PLUGIN_DATA: path.join(fixture, 'data') }, fallbackRoot: pluginRoot,
    });
    client = new Client({ name: 'workspace-test', version: '1' }, { capabilities: roots ? { roots: {} } : {} });
    if (roots) {
      client.setRequestHandler('roots/list', () => ({
        roots: roots().map((p) => ({ uri: pathToFileURL(p).href })),
      }));
    }
    const [toServer, toClient] = InMemoryTransport.createLinkedPair();
    await server.shell.server.connect(toClient);
    await client.connect(toServer);
    return server;
  }

  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });

  it('keeps global launch unselected even with an unrelated cwd or a single historical project', async () => {
    const server = await connect(globalInstall);
    server.shell.stateStore.recordRecentTarget(project, 'workspace');
    const history = server.shell.stateStore.getRecentTargets();
    const startup = await call('open_workbench');
    expect(startup.structuredContent).toMatchObject({
      workspace: null, impact: null, checkpoints: [], recentWorkspaces: history,
    });
    expect((await call('list_checkpoints')).structuredContent).toMatchObject({ checkpoints: [] });
    expect((await call('analyze_diff_impact')).isError).toBe(true);
    expect((await call('app_read_chunk', { targetPath: 'source.txt' })).isError).toBe(true);
    const selected = await call('app_get_workbench_state', { workspacePath: project });
    expect(selected.structuredContent).toMatchObject({ workspace: { workspaceRoot: project.split(path.sep).join('/') } });
    vi.mocked(process.cwd).mockReturnValue(globalInstall);
    expect((await call('app_get_workbench_state')).structuredContent).toMatchObject({ workspace: null });
    expect(server.shell.stateStore.getRecentTargets()).toEqual(history);
  });

  it('uses the same wire path for checkpoint and workbench responses and translates missing previews', async () => {
    await connect(globalInstall);
    const state = await call('app_get_workbench_state', { workspacePath: project });
    const listed = await call('list_checkpoints', { workspacePath: project });
    expect(listed.structuredContent).toMatchObject({ workspaceRoot: toPosixPath(project) });
    expect(state.structuredContent).toMatchObject({ workspaceRoot: toPosixPath(project) });
    const preview = await call('app_preview_rollback', { workspacePath: project, checkpointId: 'missing-42' });
    expect(preview.isError).toBe(true);
    const message = preview.content?.[0];
    if (!message || message.type !== 'text') throw new Error('Missing tool error');
    expect(getUiStrings('zh-CN').notice(String(message.text))).toBe('找不到检查点“missing-42”。');
    expect(getUiStrings('en').notice(String(message.text))).toBe('Error: Checkpoint "missing-42" not found.');
  });

  it('does not open or scan a historical project during global server warm-up', async () => {
    const server = await connect(globalInstall);
    server.shell.stateStore.recordRecentTarget(project, 'workspace');
    const scan = vi.spyOn(server.impactAnalyzer, 'analyzeImpact');
    await server.prewarm();
    expect(scan).not.toHaveBeenCalled();
  });

  it('joins a pending refresh instead of returning the previous warm result', async () => {
    const server = await connect(globalInstall);
    const read = (forceRefresh: boolean) => call('app_get_workbench_state', { workspacePath: project, forceRefresh });
    await read(false);
    fs.writeFileSync(path.join(project, 'added.ts'), 'export const added = true;');
    const analyze = server.impactAnalyzer.analyzeImpact.bind(server.impactAnalyzer);
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const scans = vi.spyOn(server.impactAnalyzer, 'analyzeImpact').mockImplementationOnce(async (...args) => {
      started();
      await gate;
      return analyze(...args);
    });
    const refresh = read(true);
    await entered;
    const ordinary = read(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    release();
    const results = await Promise.all([refresh, ordinary]);
    for (const result of results) {
      expect(result.structuredContent).toMatchObject({ impact: { totalIndexedCodeFiles: 1 } });
    }
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it('keeps the newest refresh cached when an older scan finishes last', async () => {
    const server = await connect(globalInstall);
    const analyze = server.impactAnalyzer.analyzeImpact.bind(server.impactAnalyzer);
    let captured!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { captured = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(server.impactAnalyzer, 'analyzeImpact').mockImplementationOnce(async (...args) => {
      const previous = await analyze(...args);
      captured();
      await gate;
      return previous;
    });
    const read = (forceRefresh: boolean) => call('app_get_workbench_state', { workspacePath: project, forceRefresh });
    const older = read(true);
    try {
      await started;
      fs.writeFileSync(path.join(project, 'new.ts'), 'export const n = 1;');
      expect((await read(true)).structuredContent).toMatchObject({ impact: { totalIndexedCodeFiles: 1 } });
    } finally {
      release();
      await older;
    }
    expect((await read(false)).structuredContent).toMatchObject({
      impact: { totalIndexedCodeFiles: 1 }, serverTiming: { cacheHit: true },
    });
  });

  it('uses current host roots on each implicit request and leaves multiple roots for selection', async () => {
    let roots = [project];
    await connect(globalInstall, () => roots);
    expect((await call('open_workbench')).structuredContent).toMatchObject({
      workspaceRoot: toPosixPath(project), hostWorkspacePaths: roots.map(toPosixPath),
    });
    expect((await call('list_checkpoints')).structuredContent).toMatchObject({ workspaceRoot: toPosixPath(project) });
    roots = [cwd];
    expect((await call('list_checkpoints')).structuredContent).toMatchObject({ workspaceRoot: toPosixPath(cwd) });
    roots = [project, cwd];
    expect((await call('open_workbench')).structuredContent).toMatchObject({
      workspace: null, hostWorkspacePaths: roots.map(toPosixPath),
    });
    expect((await call('list_checkpoints', { workspacePath: cwd })).structuredContent).toMatchObject({ workspaceRoot: toPosixPath(cwd) });
  });

  it('returns an error for an explicit invalid workspace even when a host root exists', async () => {
    const roots = vi.fn(() => [project]);
    await connect(globalInstall, roots);
    const invalid = await call('open_workbench', { workspacePath: path.join(fixture, 'missing') });
    expect(invalid.isError).toBe(true);
    expect((await call('open_workbench', { workspacePath: '' })).isError).toBe(true);
    expect((await call('app_read_chunk', { workspaceRoot: cwd, targetPath: 'source.txt' })).isError).toBeFalsy();
    expect(roots).not.toHaveBeenCalled();
  });

  it('preserves the project owning a workspace installation and the cwd of a standalone CLI', async () => {
    await connect(directory('project/.agents/plugins/diffatlas'));
    expect((await call('list_checkpoints')).structuredContent).toMatchObject({ workspaceRoot: toPosixPath(project) });
    await client.close();
    await connect(directory('standalone'));
    expect((await call('list_checkpoints')).structuredContent).toMatchObject({ workspaceRoot: toPosixPath(cwd) });
  });

  it('retains the canonical workspace for hydration when trajectory data must be truncated', () => {
    const result = enforceTrajectoryBudget('summary', { workspaceRoot: project, files: 'x'.repeat(1_000) }, 700);
    expect(result).toMatchObject({ _truncatedForTrajectory: true, workspaceRoot: project });
  });
});
