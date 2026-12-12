import {
  mintInternalWorkerContext,
  type WorkerExecutionContext,
} from "@oms/database/worker-internal";

export function createWorkerExecutionContext(workerId: string): WorkerExecutionContext {
  return mintInternalWorkerContext({ workerId });
}
