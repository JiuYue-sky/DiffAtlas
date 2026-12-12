import { spawn } from 'node:child_process';

export interface SafeCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Hard execution timeout in milliseconds (default: 5000ms) */
  timeoutMs?: number;
  /** Maximum combined stdout/stderr capture size in bytes (default: 2 MiB) */
  maxOutputBytes?: number;
  /** Optional stdin payload */
  stdinData?: string;
}

export interface SafeCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputTruncated: boolean;
  durationMs: number;
}

/**
 * Terminate a child process and its descendants without hanging.
 * - Windows: `taskkill /PID <pid> /T /F` kills the entire Win32 process tree.
 * - macOS / Linux: kills the negative PGID (`-pid`, created via `detached: true` setsid) + direct `pid`.
 */
function forceKillProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => { /* The direct child is also killed by the caller. */ });
      killer.unref();
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // Fallback if process is not a group leader
      }
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // Process already exited.
  }
}

/**
 * Spawns a subprocess (`shell: false` strictly enforced against command injection)
 * with a hard timeout circuit breaker and output byte cap so no external tool can hang or OOM.
 */
export async function runCommandSafe(
  command: string,
  args: readonly string[],
  options: SafeCommandOptions = {},
): Promise<SafeCommandResult> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? 5_000);
  const maxOutputBytes = Math.max(4_096, options.maxOutputBytes ?? 2 * 1024 * 1024);
  const start = performance.now();

  const signal = options.signal;
  signal?.throwIfAborted();
  return new Promise<SafeCommandResult>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let fallback: NodeJS.Timeout | undefined;
    let outputTruncated = false;
    let totalBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      clearTimeout(fallback);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (exitCode: number | null, extraErr?: string) => {
      if (settled) return;
      cleanup();
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderrBase = Buffer.concat(stderrChunks).toString('utf8');
      const stderr = extraErr ? (stderrBase ? `${stderrBase}\n${extraErr}` : extraErr) : stderrBase;
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        outputTruncated,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
      });
    };

    let child: ReturnType<typeof spawn>;
    const terminate = () => {
      forceKillProcessTree(child.pid);
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    };
    const onAbort = () => {
      if (settled) return;
      cleanup();
      if (!timedOut) terminate();
      reject(signal?.reason);
    };
    try {
      child = spawn(command, [...args], {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish(-1, msg);
      return;
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      terminate();
      // Guarantee resolution within 200ms even if OS pipes linger on Windows
      fallback = setTimeout(() => finish(null, `Process timed out after ${timeoutMs}ms`), 150).unref();
    }, timeoutMs);
    timer.unref();

    const collectChunk = (target: Buffer[], chunk: Buffer) => {
      if (settled || outputTruncated) return;
      if (totalBytes + chunk.length > maxOutputBytes) {
        const remaining = Math.max(0, maxOutputBytes - totalBytes);
        if (remaining > 0) {
          target.push(chunk.subarray(0, remaining));
        }
        totalBytes = maxOutputBytes;
        outputTruncated = true;
        return;
      }
      target.push(chunk);
      totalBytes += chunk.length;
    };

    child.stdout?.on('data', (chunk: Buffer) => collectChunk(stdoutChunks, chunk));
    child.stderr?.on('data', (chunk: Buffer) => collectChunk(stderrChunks, chunk));

    child.on('error', (err) => {
      finish(-1, err.message);
    });

    child.on('close', (code) => {
      finish(code);
    });

    // Guard against unhandled EPIPE if the child exits before consuming stdin
    child.stdin?.on('error', () => {
      // Ignore broken pipe when child terminates early
    });
    if (options.stdinData !== undefined) {
      child.stdin?.end(options.stdinData, 'utf8');
    } else {
      child.stdin?.end();
    }
  });
}

export class ToolTimeoutError extends Error {
  constructor(label: string, readonly timeoutMs: number, readonly elapsedMs: number) {
    super(`Circuit breaker tripped for "${label}" after ${timeoutMs}ms`);
  }
}

/** Forward a caller cancellation or deadline to the operation and stop waiting for its result. */
export async function withTimeoutCircuitBreaker<T>(
  label: string,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  parentSignal?.throwIfAborted();
  const start = performance.now();
  const controller = new AbortController();
  const timeoutError = () => new ToolTimeoutError(label, timeoutMs, Math.round(performance.now() - start));
  const onCancel = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener('abort', onCancel, { once: true });
  const timer = setTimeout(() => controller.abort(timeoutError()), timeoutMs).unref();
  const signal = controller.signal;
  let onAbort!: () => void;
  try {
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const result = await Promise.race([operation(signal), cancelled]);
    // A synchronous last step can finish before an overdue timer gets a turn.
    if (performance.now() - start >= timeoutMs) controller.abort(timeoutError());
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onCancel);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Installs a fail-open self-termination watchdog inside synchronous CLI hooks
 * (`PreToolUse` / `PostToolUse`) so a hung filesystem call can never stall the Agent loop.
 */
export function installHookFailOpenWatchdog(timeoutMs: number, onTrip: () => never): () => void {
  const timer = setTimeout(() => {
    onTrip();
  }, timeoutMs);
  timer.unref();
  return () => clearTimeout(timer);
}
