import { setImmediate as nextTurn } from 'node:timers/promises';
import type { ToolTimeoutError } from '../kit/process-guard.js';
import { ActionableToolError } from '../kit/types.js';

export const MAX_WORKSPACE_FILES = 20_000;

function integerInRange(raw: string | undefined, min: number, max: number): number | undefined {
  if (!raw || !/^\d+$/.test(raw.trim())) return undefined;
  const value = Number(raw);
  return value >= min && value <= max ? value : undefined;
}

export function scanBudget(env: NodeJS.ProcessEnv) {
  return {
    timeoutMs: integerInRange(env.DIFFATLAS_TOOL_TIMEOUT_MS, 100, 300_000),
    maxFiles: integerInRange(env.DIFFATLAS_MAX_FILES, 1, MAX_WORKSPACE_FILES) ?? MAX_WORKSPACE_FILES,
  };
}

export function scanTimeoutError({ timeoutMs, elapsedMs }: ToolTimeoutError): ActionableToolError {
  return new ActionableToolError(
    'SCAN_TIMEOUT',
    `Workspace scan timed out after ${timeoutMs} ms.`,
    'Set workspacePath to a smaller subproject or increase DIFFATLAS_TOOL_TIMEOUT_MS and restart the MCP server.',
    { timeoutMs, elapsedMs },
  );
}

export function checkWorkspaceSize(files: number, maxFiles: number, start: number): void {
  if (files <= maxFiles) return;
  throw new ActionableToolError(
    'WORKSPACE_TOO_LARGE',
    `Workspace has at least ${files} eligible files (limit ${maxFiles}).`,
    'Set workspacePath to a smaller subproject. targetFiles only selects the starting points for analysis.',
    { filesAtLeast: files, maxFiles, elapsedMs: Math.round(performance.now() - start) },
  );
}

/** Yield to timers and MCP cancellation even when a whole batch hits the in-memory cache. */
export function scanCheckpoint(signal?: AbortSignal) {
  let resumeAt = performance.now() + 12;
  return async () => {
    signal?.throwIfAborted();
    if (performance.now() < resumeAt) return;
    await nextTurn();
    signal?.throwIfAborted();
    resumeAt = performance.now() + 12;
  };
}
