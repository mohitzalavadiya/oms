import http from "node:http";
import type { WorkerLogger } from "./logger";

export interface HealthStateSnapshot {
  readonly workerId: string;
  readonly shuttingDown: boolean;
  readonly activeJobs: number;
  readonly listenMode: "POLL_ONLY" | "LISTEN_AND_POLL";
  readonly listenConnected: boolean;
  readonly lastTickAt: string | null;
}

export interface WorkerHealthServer {
  readonly port: number;
  close(): Promise<void>;
}

export async function startWorkerHealthServer(options: {
  readonly port: number;
  readonly logger: WorkerLogger;
  readonly checkDbPing: () => Promise<boolean>;
  readonly getSnapshot: () => HealthStateSnapshot;
}): Promise<WorkerHealthServer> {
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" || (req.url !== "/healthz" && req.url !== "/")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
      return;
    }

    const snap = options.getSnapshot();
    if (snap.shuttingDown) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "shutting_down", ...snap }));
      return;
    }

    void options
      .checkDbPing()
      .then((dbOk) => {
        const statusCode = dbOk ? 200 : 503;
        res.writeHead(statusCode, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: dbOk ? "ok" : "db_unavailable",
            dbOk,
            ...snap,
          })
        );
      })
      .catch(() => {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "db_unavailable", dbOk: false, ...snap }));
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : options.port;
  options.logger.info("WORKER_HEALTH_SERVER_STARTED", {
    host: "127.0.0.1",
    port: boundPort,
  });

  return {
    port: boundPort,
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
