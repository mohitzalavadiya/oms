import { Client } from "pg";
import { loadDatabaseCaCertificate } from "@oms/database";
import type { WorkerLogger } from "./logger";

export const SYNC_WAKEUP_CHANNEL = "oms_sync_wakeup";

export interface WakeupListenClient {
  connect(): Promise<void>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
  on(event: "notification", listener: (msg: { channel: string; payload?: string }) => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  on(event: "end", listener: () => void): this;
}

export interface WakeupSubscriberOptions {
  readonly listenEnabled: boolean;
  readonly connectionString: string | null;
  readonly logger: WorkerLogger;
  readonly onWakeup: () => void;
  readonly createClient?: (connectionString: string) => WakeupListenClient;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
}

export interface WakeupSubscriber {
  readonly mode: "POLL_ONLY" | "LISTEN_AND_POLL";
  start(): Promise<void>;
  stop(): Promise<void>;
  isConnected(): boolean;
}

export function createWakeupSubscriber(options: WakeupSubscriberOptions): WakeupSubscriber {
  if (!options.listenEnabled || !options.connectionString) {
    return {
      mode: "POLL_ONLY",
      async start() {
        options.logger.info("WORKER_WAKEUP_POLL_ONLY", {
          reason: "LISTEN disabled; polling is active",
        });
      },
      async stop() {},
      isConnected() {
        return false;
      },
    };
  }

  const connectionString = options.connectionString;
  const baseBackoffMs = options.baseBackoffMs ?? 1_000;
  const maxBackoffMs = options.maxBackoffMs ?? 30_000;
  const clientFactory =
    options.createClient ??
    ((cs: string) => {
      const cert = loadDatabaseCaCertificate();
      return new Client({
        connectionString: cs,
        ssl: { ca: cert.pem, rejectUnauthorized: true },
      }) as unknown as WakeupListenClient;
    });

  let stopped = false;
  let connected = false;
  let reconnectAttempts = 0;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let activeClient: WakeupListenClient | null = null;

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) {
      return;
    }
    const exp = Math.min(maxBackoffMs, baseBackoffMs * 2 ** reconnectAttempts);
    const jitter = Math.floor(Math.random() * Math.min(500, Math.floor(exp * 0.25)));
    const delayMs = Math.min(maxBackoffMs, exp + jitter);
    reconnectAttempts += 1;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectAndListen();
    }, delayMs);
    reconnectTimer.unref?.();
  }

  async function teardownActiveClient() {
    const client = activeClient;
    activeClient = null;
    connected = false;
    if (client) {
      try {
        await client.end();
      } catch {
        // Ignore close errors during teardown
      }
    }
  }

  async function connectAndListen() {
    if (stopped) {
      return;
    }
    await teardownActiveClient();

    const client = clientFactory(connectionString);
    activeClient = client;

    client.on("notification", (msg) => {
      if (stopped) return;
      if (msg.channel === SYNC_WAKEUP_CHANNEL) {
        options.onWakeup();
      }
    });

    client.on("error", (err) => {
      if (stopped) return;
      connected = false;
      options.logger.warn("WORKER_LISTEN_CLIENT_ERROR", { error: err });
      void teardownActiveClient().then(() => scheduleReconnect());
    });

    client.on("end", () => {
      if (stopped) return;
      connected = false;
      options.logger.warn("WORKER_LISTEN_CLIENT_ENDED", {});
      activeClient = null;
      scheduleReconnect();
    });

    try {
      await client.connect();
      if (stopped) {
        await teardownActiveClient();
        return;
      }
      await client.query(`LISTEN ${SYNC_WAKEUP_CHANNEL}`);
      connected = true;
      reconnectAttempts = 0;
      options.logger.info("WORKER_LISTEN_REGISTERED", {
        channel: SYNC_WAKEUP_CHANNEL,
      });
      // Immediate catch-up poll upon re-registration
      options.onWakeup();
    } catch (err) {
      connected = false;
      options.logger.warn("WORKER_LISTEN_CONNECT_FAILED", { error: err });
      await teardownActiveClient();
      scheduleReconnect();
    }
  }

  return {
    mode: "LISTEN_AND_POLL",
    async start() {
      stopped = false;
      await connectAndListen();
    },
    async stop() {
      stopped = true;
      clearReconnectTimer();
      await teardownActiveClient();
    },
    isConnected() {
      return connected;
    },
  };
}
