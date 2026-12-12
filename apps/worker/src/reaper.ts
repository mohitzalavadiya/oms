import type { Channel, MarketplaceSyncJob, SyncJobType } from "@prisma/client";
import {
  reapGlobalExhaustedSyncJobsForWorker,
  type WorkerExecutionContext,
} from "@oms/database/worker-internal";
import type { WorkerLogger } from "./logger";

export interface ReaperDependencies {
  readonly reapJobs?: typeof reapGlobalExhaustedSyncJobsForWorker;
  readonly logger: WorkerLogger;
}

export async function runExhaustedJobReaperOnce(
  workerCtx: WorkerExecutionContext,
  input: {
    readonly supportedJobTypes: readonly SyncJobType[];
    readonly supportedChannels: readonly Channel[];
    readonly limit?: number;
  },
  deps: ReaperDependencies
): Promise<MarketplaceSyncJob[]> {
  const reapFn = deps.reapJobs ?? reapGlobalExhaustedSyncJobsForWorker;
  const reaped = await reapFn(workerCtx, {
    supportedJobTypes: input.supportedJobTypes,
    supportedChannels: input.supportedChannels,
    limit: input.limit ?? 50,
  });

  if (reaped.length > 0) {
    deps.logger.info("WORKER_EXHAUSTED_JOBS_REAPED", {
      count: reaped.length,
      jobIds: reaped.map((j) => j.id),
    });
  }
  return reaped;
}
