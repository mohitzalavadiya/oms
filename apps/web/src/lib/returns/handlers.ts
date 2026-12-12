import {
  ContextAuthorizationError,
  DomainServiceError,
  IdempotencyConflictError,
  type TenantContext,
  createReturnFromRto,
  createReturnRequest,
  upsertReturnShipment,
  recordReturnReceipt,
  closeShortReceipt,
  recordReturnInspection,
  reverseReturnInspection,
  recordRejectedClaimCustodyOutcome,
  getQcEvidenceSignedUrl,
  recordRefundTransaction,
  updateRefundStatus,
  updateRefundDisputeStatus,
  recordRefundRecovery,
  getOrderRefundEligibilitySummary,
} from "@oms/database";
import type {
  CloseShortReceiptInput,
  CreateRefundTransactionInput,
  CreateReturnFromRtoInput,
  CreateReturnRequestInput,
  GetQcEvidenceSignedUrlInput,
  RecordRefundRecoveryInput,
  RecordRejectedClaimCustodyOutcomeInput,
  RecordReturnInspectionInput,
  RecordReturnReceiptInput,
  ReverseReturnInspectionInput,
  UpdateRefundDisputeStatusInput,
  UpdateRefundStatusInput,
  UpsertReturnShipmentInput,
} from "@oms/shared";

export type ReturnsActionResult<T = unknown> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: string;
      code?: string;
      statusCode?: number;
    };

export interface ReturnsHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: TenantContext }>;
  createReturnRequest: typeof createReturnRequest;
  createReturnFromRto: typeof createReturnFromRto;
  upsertReturnShipment: typeof upsertReturnShipment;
  recordReturnReceipt: typeof recordReturnReceipt;
  closeShortReceipt: typeof closeShortReceipt;
  recordReturnInspection: typeof recordReturnInspection;
  reverseReturnInspection: typeof reverseReturnInspection;
  recordRejectedClaimCustodyOutcome: typeof recordRejectedClaimCustodyOutcome;
  getQcEvidenceSignedUrl: typeof getQcEvidenceSignedUrl;
  recordRefundTransaction: typeof recordRefundTransaction;
  updateRefundStatus: typeof updateRefundStatus;
  updateRefundDisputeStatus: typeof updateRefundDisputeStatus;
  recordRefundRecovery: typeof recordRefundRecovery;
  getOrderRefundEligibilitySummary: typeof getOrderRefundEligibilitySummary;
  revalidateReturnsPaths: (ids?: {
    returnId?: string;
    inspectionId?: string;
    refundTransactionId?: string;
    orderId?: string;
  }) => void;
}

export function mapReturnsActionError(err: unknown): ReturnsActionResult<never> {
  if (err instanceof DomainServiceError) {
    return {
      ok: false,
      error: err.message,
      code: err.reason ?? err.code,
      statusCode: err.statusCode,
    };
  }
  if (err instanceof IdempotencyConflictError) {
    return {
      ok: false,
      error: err.message,
      code: err.code,
      statusCode: 409,
    };
  }
  if (err instanceof ContextAuthorizationError) {
    return {
      ok: false,
      error: err.message,
      code: err.code,
      statusCode: 403,
    };
  }
  return {
    ok: false,
    error: err instanceof Error ? err.message : "Operation failed",
    code: "INTERNAL_ERROR",
    statusCode: 500,
  };
}

export async function executeCreateReturnRequest(
  input: CreateReturnRequestInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ id: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.createReturnRequest(tenantContext, input);
    deps.revalidateReturnsPaths({ returnId: res.returnRequest.id, orderId: res.returnRequest.orderId });
    return { ok: true, data: { id: res.returnRequest.id, idempotent: res.idempotent } };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeCreateReturnFromRto(
  input: CreateReturnFromRtoInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ id: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.createReturnFromRto(tenantContext, input);
    deps.revalidateReturnsPaths({ returnId: res.returnRequest.id, orderId: res.returnRequest.orderId });
    return { ok: true, data: { id: res.returnRequest.id, idempotent: res.idempotent } };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeUpsertReturnShipment(
  input: UpsertReturnShipmentInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ shipmentId: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.upsertReturnShipment(tenantContext, input);
    deps.revalidateReturnsPaths({ returnId: res.returnRequest.id });
    return { ok: true, data: { shipmentId: res.returnShipment.id, idempotent: res.idempotent } };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeRecordReturnReceipt(
  input: RecordReturnReceiptInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ returnId: string; status: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.recordReturnReceipt(tenantContext, input);
    deps.revalidateReturnsPaths({ returnId: res.returnRequest.id });
    return {
      ok: true,
      data: {
        returnId: res.returnRequest.id,
        status: res.returnRequest.status,
        idempotent: res.idempotent,
      },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeCloseShortReceipt(
  input: CloseShortReceiptInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ returnId: string; status: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.closeShortReceipt(tenantContext, input);
    deps.revalidateReturnsPaths({ returnId: res.returnRequest.id });
    return {
      ok: true,
      data: {
        returnId: res.returnRequest.id,
        status: res.returnRequest.status,
        idempotent: res.idempotent,
      },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeRecordReturnInspection(
  input: RecordReturnInspectionInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ inspectionId: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.recordReturnInspection(tenantContext, input);
    deps.revalidateReturnsPaths({
      returnId: res.returnRequest.id,
      inspectionId: res.inspection.id,
    });
    return { ok: true, data: { inspectionId: res.inspection.id, idempotent: res.idempotent } };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeReverseReturnInspection(
  input: ReverseReturnInspectionInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ inspectionId: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.reverseReturnInspection(tenantContext, input);
    deps.revalidateReturnsPaths({
      returnId: res.returnRequest.id,
      inspectionId: res.inspection.id,
    });
    return { ok: true, data: { inspectionId: res.inspection.id, idempotent: res.idempotent } };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeRecordRejectedClaimCustodyOutcome(
  input: RecordRejectedClaimCustodyOutcomeInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ inspectionId: string; rejectedCustodyStatus: string | null }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.recordRejectedClaimCustodyOutcome(tenantContext, input);
    deps.revalidateReturnsPaths({
      returnId: res.returnRequest.id,
      inspectionId: res.inspection.id,
    });
    return {
      ok: true,
      data: {
        inspectionId: res.inspection.id,
        rejectedCustodyStatus: res.inspection.rejectedCustodyStatus,
      },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeGetQcEvidenceSignedUrl(
  input: GetQcEvidenceSignedUrlInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ signedUrl: string; expiresInSeconds: number }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.getQcEvidenceSignedUrl(tenantContext, input);
    return {
      ok: true,
      data: { signedUrl: res.signedUrl, expiresInSeconds: res.expiresInSeconds },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeGetOrderRefundEligibility(
  orderId: string,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<Awaited<ReturnType<typeof getOrderRefundEligibilitySummary>>>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.getOrderRefundEligibilitySummary(tenantContext, orderId);
    return { ok: true, data: res };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeRecordRefundTransaction(
  input: CreateRefundTransactionInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ refundTransactionId: string; idempotent: boolean }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.recordRefundTransaction(tenantContext, input);
    deps.revalidateReturnsPaths({
      refundTransactionId: res.refundTransaction.id,
      orderId: res.refundTransaction.orderId,
      returnId: res.refundTransaction.returnRequestId ?? undefined,
    });
    return {
      ok: true,
      data: { refundTransactionId: res.refundTransaction.id, idempotent: res.idempotent },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeUpdateRefundStatus(
  input: UpdateRefundStatusInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ refundTransactionId: string; status: string }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.updateRefundStatus(tenantContext, input);
    deps.revalidateReturnsPaths({
      refundTransactionId: res.refundTransaction.id,
      orderId: res.refundTransaction.orderId,
    });
    return {
      ok: true,
      data: { refundTransactionId: res.refundTransaction.id, status: res.refundTransaction.status },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeUpdateRefundDisputeStatus(
  input: UpdateRefundDisputeStatusInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ refundTransactionId: string; disputeStatus: string }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.updateRefundDisputeStatus(tenantContext, input);
    deps.revalidateReturnsPaths({
      refundTransactionId: res.refundTransaction.id,
      orderId: res.refundTransaction.orderId,
    });
    return {
      ok: true,
      data: {
        refundTransactionId: res.refundTransaction.id,
        disputeStatus: res.refundTransaction.disputeStatus,
      },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}

export async function executeRecordRefundRecovery(
  input: RecordRefundRecoveryInput,
  deps: ReturnsHandlerDeps
): Promise<ReturnsActionResult<{ refundTransactionId: string; status: string; disputeStatus: string }>> {
  try {
    const { tenantContext } = await deps.requireWorkspace();
    const res = await deps.recordRefundRecovery(tenantContext, input);
    deps.revalidateReturnsPaths({
      refundTransactionId: res.refundTransaction.id,
      orderId: res.refundTransaction.orderId,
    });
    return {
      ok: true,
      data: {
        refundTransactionId: res.refundTransaction.id,
        status: res.refundTransaction.status,
        disputeStatus: res.refundTransaction.disputeStatus,
      },
    };
  } catch (err) {
    return mapReturnsActionError(err);
  }
}
