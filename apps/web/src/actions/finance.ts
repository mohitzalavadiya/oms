"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  allocateBankPayout,
  archiveSettlementImportProfile,
  attachBankPayoutEvidence,
  createSettlementImportProfile,
  reconcileSettlementBatch,
  recordBankPayout,
  reopenDiscrepancy,
  reverseBankReconciliationMatch,
  reverseFinancialTransaction,
  updateDiscrepancyStatus,
} from "@oms/database";
import type {
  AllocateBankPayoutInput,
  ArchiveSettlementImportProfileInput,
  AttachBankPayoutEvidenceInput,
  CreateSettlementImportProfileInput,
  ReconcileSettlementBatchInput,
  RecordBankPayoutInput,
  ReopenDiscrepancyInput,
  ReverseBankReconciliationMatchInput,
  ReverseFinancialTransactionInput,
  UpdateDiscrepancyStatusInput,
} from "@oms/shared";

function revalidateFinancePaths() {
  revalidatePath("/finance");
  revalidatePath("/finance/settlements");
  revalidatePath("/finance/imports");
  revalidatePath("/finance/payouts");
  revalidatePath("/finance/discrepancies");
  revalidatePath("/finance/reconciliation");
  revalidatePath("/finance/reports");
}

export async function createSettlementProfileAction(
  input: CreateSettlementImportProfileInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await createSettlementImportProfile(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function archiveSettlementProfileAction(
  input: ArchiveSettlementImportProfileInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await archiveSettlementImportProfile(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function reconcileSettlementBatchAction(
  input: ReconcileSettlementBatchInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await reconcileSettlementBatch(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function reverseFinancialTransactionAction(
  input: ReverseFinancialTransactionInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await reverseFinancialTransaction(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function recordBankPayoutAction(input: RecordBankPayoutInput) {
  const { tenantContext } = await requireWorkspace();
  const res = await recordBankPayout(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function attachBankPayoutEvidenceAction(
  input: AttachBankPayoutEvidenceInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await attachBankPayoutEvidence(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function allocateBankPayoutAction(input: AllocateBankPayoutInput) {
  const { tenantContext } = await requireWorkspace();
  const res = await allocateBankPayout(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function reverseBankReconciliationMatchAction(
  input: ReverseBankReconciliationMatchInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await reverseBankReconciliationMatch(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function updateDiscrepancyStatusAction(
  input: UpdateDiscrepancyStatusInput
) {
  const { tenantContext } = await requireWorkspace();
  const res = await updateDiscrepancyStatus(tenantContext, input);
  revalidateFinancePaths();
  return res;
}

export async function reopenDiscrepancyAction(input: ReopenDiscrepancyInput) {
  const { tenantContext } = await requireWorkspace();
  const res = await reopenDiscrepancy(tenantContext, input);
  revalidateFinancePaths();
  return res;
}
