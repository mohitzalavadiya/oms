import {
  claimGlobalPendingSyncJobsForWorker,
  type WorkerExecutionContext,
} from "@oms/database/worker-internal";
import type { WorkerConfig } from "./config";
import {
  dispatchClaimedSyncJob,
  type DispatcherDependencies,
  type OrderSyncExecutor,
  type OrderSyncExecutorRegistry,
  type TokenRefreshExecutorRegistry,
} from "./dispatcher";
import type { WorkerLogger } from "./logger";
import { runExhaustedJobReaperOnce } from "./reaper";
import type { WakeupSubscriber } from "./wakeup";

export interface WorkerRunnerOptions {
  readonly config: WorkerConfig;
  readonly workerCtx: WorkerExecutionContext;
  readonly logger: WorkerLogger;
  readonly wakeupSubscriber: WakeupSubscriber;
  readonly tokenRefreshExecutors?: TokenRefreshExecutorRegistry;
  readonly orderSyncExecutors?: OrderSyncExecutorRegistry;
  readonly shipmentSyncExecutor?: OrderSyncExecutor;
  readonly claimJobs?: typeof claimGlobalPendingSyncJobsForWorker;
  readonly dispatcherOverrides?: Partial<DispatcherDependencies>;
  readonly onDbDisconnect?: () => Promise<void>;
}

export interface WorkerRunner {
  start(): Promise<void>;
  notifyWakeup(): void;
  runSingleTick(): Promise<{ readonly claimed: number; readonly reaped: number }>;
  shutdown(): Promise<void>;
  getHealthState(): {
    readonly workerId: string;
    readonly shuttingDown: boolean;
    readonly activeJobs: number;
    readonly listenMode: "POLL_ONLY" | "LISTEN_AND_POLL";
    readonly listenConnected: boolean;
    readonly lastTickAt: string | null;
  };
}

export function createWorkerRunner(options: WorkerRunnerOptions): WorkerRunner {
  const { config, workerCtx, logger, wakeupSubscriber } = options;
  const claimFn = options.claimJobs ?? claimGlobalPendingSyncJobsForWorker;

  let started = false;
  let shuttingDown = false;
  let tickInFlight = false;
  let tickPending = false;
  let lastTickAt: string | null = null;
  let lastReaperAtMs = 0;

  let pollTimer: NodeJS.Timeout | null = null;
  const activeJobPromises = new Set<Promise<void>>();
  const shutdownAbortController = new AbortController();

  async function executeClaimAndDispatchCycle(): Promise<{
    readonly claimed: number;
    readonly reaped: number;
  }> {
    if (shuttingDown) {
      return { claimed: 0, reaped: 0 };
    }

    lastTickAt = new Date().toISOString();
    let reapedCount = 0;

    const nowMs = Date.now();
    if (nowMs - lastReaperAtMs >= config.reaperIntervalMs) {
      lastReaperAtMs = nowMs;
      try {
        const reaped = await runExhaustedJobReaperOnce(
          workerCtx,
          {
            supportedJobTypes: config.enabledJobTypes,
            supportedChannels: config.enabledChannels,
          },
          { logger }
        );
        reapedCount = reaped.length;
      } catch (err) {
        logger.warn("WORKER_REAPER_ERROR", { error: err });
      }
    }

    const availableSlots = Math.max(0, config.concurrency - activeJobPromises.size);
    if (availableSlots === 0 || shuttingDown) {
      return { claimed: 0, reaped: reapedCount };
    }

    const claimLimit = Math.min(config.batchSize, availableSlots);
    const claimed = await claimFn(workerCtx, {
      workerId: config.workerId,
      supportedJobTypes: config.enabledJobTypes,
      supportedChannels: config.enabledChannels,
      limit: claimLimit,
      leaseDurationMs: config.leaseDurationMs,
    });

    for (const item of claimed) {
      const task = dispatchClaimedSyncJob(
        workerCtx,
        item,
        {
          logger,
          enabledChannels: config.enabledChannels,
          enabledJobTypes: config.enabledJobTypes,
          leaseDurationMs: config.leaseDurationMs,
          oauthLockDurationMs: config.oauthLockDurationMs,
          heartbeatIntervalMs: config.heartbeatIntervalMs,
          httpTimeoutMs: config.httpTimeoutMs,
          tokenRefreshExecutors: options.tokenRefreshExecutors,
          orderSyncExecutors: options.orderSyncExecutors,
          shipmentSyncExecutor: options.shipmentSyncExecutor,
          ...options.dispatcherOverrides,
        },
        shutdownAbortController.signal
      )
        .then(() => {})
        .catch((err) => {
          logger.error("WORKER_DISPATCH_UNHANDLED_ERROR", {
            jobId: item.job.id,
            error: err,
          });
        })
        .finally(() => {
          activeJobPromises.delete(task);
          if (!shuttingDown && activeJobPromises.size < config.concurrency) {
            triggerTick();
          }
        });

      activeJobPromises.add(task);
    }

    return { claimed: claimed.length, reaped: reapedCount };
  }

  function triggerTick() {
    if (shuttingDown) return;
    if (tickInFlight) {
      tickPending = true;
      return;
    }
    tickInFlight = true;
    void executeClaimAndDispatchCycle()
      .catch((err) => {
        logger.warn("WORKER_POLL_TICK_ERROR", { error: err });
      })
      .finally(() => {
        tickInFlight = false;
        if (tickPending && !shuttingDown) {
          tickPending = false;
          triggerTick();
        }
      });
  }

  return {
    async start() {
      if (started) return;
      started = true;
      logger.info("WORKER_STARTING", {
        workerId: config.workerId,
        activeKeyVersion: config.activeKeyVersion,
        batchSize: config.batchSize,
        concurrency: config.concurrency,
        pollIntervalMs: config.pollIntervalMs,
        listenMode: wakeupSubscriber.mode,
        enabledChannels: config.enabledChannels,
        enabledJobTypes: config.enabledJobTypes,
      });

      await wakeupSubscriber.start();
      pollTimer = setInterval(() => {
        triggerTick();
      }, config.pollIntervalMs);
      pollTimer.unref?.();

      triggerTick();
    },

    notifyWakeup() {
      triggerTick();
    },

    async runSingleTick() {
      const res = await executeClaimAndDispatchCycle();
      if (activeJobPromises.size > 0) {
        await Promise.allSettled([...activeJobPromises]);
      }
      return res;
    },

    async shutdown() {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info("WORKER_SHUTTING_DOWN", {
        workerId: config.workerId,
        activeJobs: activeJobPromises.size,
      });

      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }

      await wakeupSubscriber.stop();

      if (activeJobPromises.size > 0) {
        const gracePromise = Promise.allSettled([...activeJobPromises]);
        let graceTimer: NodeJS.Timeout | null = null;
        const timeoutPromise = new Promise<"timeout">((resolve) => {
          graceTimer = setTimeout(() => resolve("timeout"), config.shutdownGraceMs);
          graceTimer.unref?.();
        });

        const winner = await Promise.race([
          gracePromise.then(() => "drained" as const),
          timeoutPromise,
        ]);
        if (graceTimer) clearTimeout(graceTimer);

        if (winner === "timeout") {
          logger.warn("WORKER_SHUTDOWN_GRACE_EXPIRED", {
            remainingJobs: activeJobPromises.size,
          });
          shutdownAbortController.abort(new Error("Shutdown grace period expired"));
          await Promise.allSettled([...activeJobPromises]);
        }
      }

      if (options.onDbDisconnect) {
        await options.onDbDisconnect();
      }
      logger.info("WORKER_STOPPED", { workerId: config.workerId });
    },

    getHealthState() {
      return {
        workerId: config.workerId,
        shuttingDown,
        activeJobs: activeJobPromises.size,
        listenMode: wakeupSubscriber.mode,
        listenConnected: wakeupSubscriber.isConnected(),
        lastTickAt,
      };
    },
  };
}
