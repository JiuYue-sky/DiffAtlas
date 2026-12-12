import { Worker, type MessagePort } from 'node:worker_threads';
import { inspectWorkspaceFiles, type WorkspaceSnapshotSummary } from '../core/git-workspace.js';
import { ImpactAnalyzer, type DiffImpactReport } from '../core/impact-analyzer.js';
import { MAX_WORKSPACE_FILES } from '../core/scan-budget.js';
import { BoundedConcurrencyQueue } from '../kit/concurrency-queue.js';

type AnalysisOptions = NonNullable<Parameters<ImpactAnalyzer['analyzeImpact']>[1]>;
type Job = Omit<AnalysisOptions, 'signal'> & { precomputedWorkspace: WorkspaceSnapshotSummary };

/** Runs inside the same standalone bundle. Never launch Git from a terminable worker. */
export function serveImpactJobs(port: MessagePort): void {
  const analyzer = new ImpactAnalyzer();
  port.on('message', async (job: Job) => {
    const report = await analyzer.analyzeImpact(job.precomputedWorkspace.workspaceRoot, job);
    port.postMessage(report);
  });
}

/**
 * Keep stdio, deadlines and Git on the main thread. Each parser worker runs one
 * job at a time so cancelling a blocked synchronous parser affects only its job.
 */
export class StdioImpactAnalyzer extends ImpactAnalyzer {
  private readonly queue = new BoundedConcurrencyQueue(2);
  private readonly idle: Worker[] = [];
  private generation = 0;

  constructor(private readonly entry: URL) {
    super();
  }

  public override clearCache(): void {
    this.generation++;
    for (const worker of this.idle.splice(0)) void worker.terminate();
  }

  public override async analyzeImpact(root: string, options: AnalysisOptions = {}): Promise<DiffImpactReport> {
    const start = performance.now();
    const { signal, ...params } = options;
    const workspace = params.precomputedWorkspace ??
      await inspectWorkspaceFiles(root, params.maxFiles ?? MAX_WORKSPACE_FILES, { signal, strictLimit: true });
    signal?.throwIfAborted();
    const job: Job = { ...params, precomputedWorkspace: workspace };
    const report = await this.queue.run(() => this.runJob(job, signal));
    return { ...report, scanDurationMs: Math.round((performance.now() - start) * 100) / 100 };
  }

  private async runJob(job: Job, signal?: AbortSignal): Promise<DiffImpactReport> {
    signal?.throwIfAborted();
    const generation = this.generation;
    const worker = this.idle.pop() ?? new Worker(this.entry, { workerData: 'diffatlas:impact' });
    worker.ref();
    let reusable = false;
    let cancel!: () => void;
    try {
      const report = await new Promise<DiffImpactReport>((resolve, reject) => {
        cancel = () => reject(signal?.reason);
        signal?.addEventListener('abort', cancel, { once: true });
        worker.once('error', reject);
        worker.once('exit', (code) => reject(new Error(`Analysis worker exited with code ${code}.`)));
        worker.once('message', resolve);
        worker.postMessage(job);
      });
      signal?.throwIfAborted();
      reusable = generation === this.generation;
      return report;
    } finally {
      signal?.removeEventListener('abort', cancel);
      worker.removeAllListeners('message');
      worker.removeAllListeners('exit');
      worker.removeAllListeners('error');
      if (reusable) {
        // Reuse topology-aware parse caches without keeping a disconnected server alive.
        worker.unref();
        this.idle.push(worker);
      } else {
        void worker.terminate();
      }
    }
  }
}
