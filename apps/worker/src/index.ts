import {
  prisma,
  refreshAmazonAccountTokenForWorker,
  scheduleAmazonEasyShipShipment,
  syncAmazonOrdersForAccount,
} from "@oms/database";
import { loadWorkerConfig } from "./config";
import { createWorkerExecutionContext } from "./context";
import { startWorkerHealthServer, type WorkerHealthServer } from "./health";
import { createWorkerLogger } from "./logger";
import { createWorkerRunner } from "./runner";
import { createWakeupSubscriber } from "./wakeup";

async function main() {
  const logger = createWorkerLogger();
  let config;
  try {
    config = loadWorkerConfig(process.env);
  } catch (err) {
    logger.error("WORKER_BOOT_CONFIG_INVALID", { error: err });
    process.exit(1);
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (err) {
    logger.error("WORKER_DB_CONNECT_FAILED", { error: err });
    process.exit(1);
  }

  const workerCtx = createWorkerExecutionContext(config.workerId);
  let runnerRef: ReturnType<typeof createWorkerRunner> | null = null;
  let healthServer: WorkerHealthServer | null = null;

  const wakeupSubscriber = createWakeupSubscriber({
    listenEnabled: config.listenEnabled,
    connectionString: config.wakeupDatabaseUrl,
    logger,
    onWakeup: () => {
      logger.info("WORKER_WAKEUP_SIGNAL_RECEIVED", {});
      runnerRef?.notifyWakeup();
    },
  });

  runnerRef = createWorkerRunner({
    config,
    workerCtx,
    logger,
    wakeupSubscriber,
    tokenRefreshExecutors: {
      AMAZON: async ({ job, tenantContext, signal }) =>
        refreshAmazonAccountTokenForWorker(tenantContext, {
          marketplaceAccountId: job.marketplaceAccountId,
          signal,
        }),
    },
    orderSyncExecutors: {
      AMAZON: async ({ job, tenantContext, signal }) =>
        syncAmazonOrdersForAccount(tenantContext, {
          marketplaceAccountId: job.marketplaceAccountId,
          signal,
        }),
    },
    shipmentSyncExecutor: async ({ job, tenantContext, signal }) => {
      if (!job.idempotencyKey) {
        throw new Error("SHIPMENT_SYNC Easy Ship job requires idempotencyKey.");
      }
      const schedule = await prisma.amazonEasyShipSchedule.findUnique({
        where: {
          workspaceId_idempotencyKey: {
            workspaceId: tenantContext.workspaceId,
            idempotencyKey: job.idempotencyKey,
          },
        },
        include: { shipment: true },
      });
      if (!schedule || !schedule.shipment) {
        throw new Error(`No AmazonEasyShipSchedule found for job ${job.id}.`);
      }
      return scheduleAmazonEasyShipShipment(
        tenantContext,
        {
          orderId: schedule.orderId,
          shipmentId: schedule.shipmentId,
          marketplaceAccountId: schedule.marketplaceAccountId,
          lengthCm: Number(schedule.shipment.lengthCm ?? 0),
          widthCm: Number(schedule.shipment.widthCm ?? 0),
          heightCm: Number(schedule.shipment.heightCm ?? 0),
          weightGrams: Math.round(Number(schedule.shipment.weightKg ?? 0) * 1000),
          selectedSlot: { slotId: schedule.slotId },
          idempotencyKey: schedule.idempotencyKey,
          leaseOwner: config.workerId,
        },
        {
          clientId: process.env.AMAZON_LWA_CLIENT_ID,
          clientSecret: process.env.AMAZON_LWA_CLIENT_SECRET,
        }
      );
      void signal;
    },
    onDbDisconnect: async () => {
      if (healthServer) {
        await healthServer.close();
        healthServer = null;
      }
      await prisma.$disconnect();
    },
  });

  if (config.healthPort !== null) {
    healthServer = await startWorkerHealthServer({
      port: config.healthPort,
      logger,
      checkDbPing: async () => {
        await prisma.$queryRaw`SELECT 1`;
        return true;
      },
      getSnapshot: () => runnerRef!.getHealthState(),
    });
  }

  let exiting = false;
  const handleSignal = (signal: string) => {
    if (exiting) return;
    exiting = true;
    logger.info("WORKER_SIGNAL_RECEIVED", { signal });
    void runnerRef!
      .shutdown()
      .then(() => process.exit(0))
      .catch((err) => {
        logger.error("WORKER_SHUTDOWN_ERROR", { error: err });
        process.exit(1);
      });
  };

  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  await runnerRef.start();
}

void main().catch((err) => {
  console.error(JSON.stringify({ level: "error", event: "WORKER_FATAL", message: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
