"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  closeShortReceipt,
  createReturnFromRto,
  createReturnRequest,
  getOrderRefundEligibilitySummary,
  getQcEvidenceSignedUrl,
  recordRefundRecovery,
  recordRefundTransaction,
  recordRejectedClaimCustodyOutcome,
  recordReturnInspection,
  recordReturnReceipt,
  reverseReturnInspection,
  updateRefundDisputeStatus,
  updateRefundStatus,
  upsertReturnShipment,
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
import {
  executeCloseShortReceipt,
  executeCreateReturnFromRto,
  executeCreateReturnRequest,
  executeGetOrderRefundEligibility,
  executeGetQcEvidenceSignedUrl,
  executeRecordRefundRecovery,
  executeRecordRefundTransaction,
  executeRecordRejectedClaimCustodyOutcome,
  executeRecordReturnInspection,
  executeRecordReturnReceipt,
  executeReverseReturnInspection,
  executeUpdateRefundDisputeStatus,
  executeUpdateRefundStatus,
  executeUpsertReturnShipment,
  type ReturnsActionResult,
  type ReturnsHandlerDeps,
} from "@/lib/returns/handlers";

export type { ReturnsActionResult };

function revalidateReturnsPaths(ids?: {
  returnId?: string;
  inspectionId?: string;
  refundTransactionId?: string;
  orderId?: string;
}): void {
  revalidatePath("/");
  revalidatePath("/returns");
  revalidatePath("/returns/qc");
  revalidatePath("/returns/refunds");
  revalidatePath("/returns/rto");
  revalidatePath("/inventory");
  revalidatePath("/inventory/movements");
  if (ids?.returnId) revalidatePath(`/returns/${ids.returnId}`);
  if (ids?.inspectionId) revalidatePath(`/returns/qc/${ids.inspectionId}`);
  if (ids?.refundTransactionId) revalidatePath(`/returns/refunds/${ids.refundTransactionId}`);
  if (ids?.orderId) revalidatePath(`/orders/${ids.orderId}`);
}

const SERVER_DEPS: ReturnsHandlerDeps = {
  requireWorkspace,
  createReturnRequest,
  createReturnFromRto,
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
  revalidateReturnsPaths,
};

export async function createReturnRequestAction(input: CreateReturnRequestInput) {
  return executeCreateReturnRequest(input, SERVER_DEPS);
}

export async function createReturnFromRtoAction(input: CreateReturnFromRtoInput) {
  return executeCreateReturnFromRto(input, SERVER_DEPS);
}

export async function upsertReturnShipmentAction(input: UpsertReturnShipmentInput) {
  return executeUpsertReturnShipment(input, SERVER_DEPS);
}

export async function recordReturnReceiptAction(input: RecordReturnReceiptInput) {
  return executeRecordReturnReceipt(input, SERVER_DEPS);
}

export async function closeShortReceiptAction(input: CloseShortReceiptInput) {
  return executeCloseShortReceipt(input, SERVER_DEPS);
}

export async function recordReturnInspectionAction(input: RecordReturnInspectionInput) {
  return executeRecordReturnInspection(input, SERVER_DEPS);
}

export async function reverseReturnInspectionAction(input: ReverseReturnInspectionInput) {
  return executeReverseReturnInspection(input, SERVER_DEPS);
}

export async function recordRejectedClaimCustodyOutcomeAction(
  input: RecordRejectedClaimCustodyOutcomeInput
) {
  return executeRecordRejectedClaimCustodyOutcome(input, SERVER_DEPS);
}

export async function getQcEvidenceSignedUrlAction(input: GetQcEvidenceSignedUrlInput) {
  return executeGetQcEvidenceSignedUrl(input, SERVER_DEPS);
}

export async function getOrderRefundEligibilityAction(orderId: string) {
  return executeGetOrderRefundEligibility(orderId, SERVER_DEPS);
}

export async function recordRefundTransactionAction(input: CreateRefundTransactionInput) {
  return executeRecordRefundTransaction(input, SERVER_DEPS);
}

export async function updateRefundStatusAction(input: UpdateRefundStatusInput) {
  return executeUpdateRefundStatus(input, SERVER_DEPS);
}

export async function updateRefundDisputeStatusAction(input: UpdateRefundDisputeStatusInput) {
  return executeUpdateRefundDisputeStatus(input, SERVER_DEPS);
}

export async function recordRefundRecoveryAction(input: RecordRefundRecoveryInput) {
  return executeRecordRefundRecovery(input, SERVER_DEPS);
}
