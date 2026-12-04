"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  adjustSafetyStock,
  ensureWorkspaceWarehouse,
  importOpeningStock,
  recordDamageCorrection,
  recordDamageWriteoff,
  recordManualStockAdjustment,
  recordStockReceipt,
} from "@oms/database";
import type {
  DamageCorrectionInput,
  DamageWriteoffInput,
  EnsureWarehouseInput,
  ManualStockAdjustmentInput,
  OpeningStockInput,
  SafetyStockAdjustmentInput,
  StockReceiptInput,
} from "@oms/shared";
import {
  executeAdjustSafetyStock,
  executeEnsureWarehouse,
  executeImportOpeningStock,
  executeRecordDamageCorrection,
  executeRecordDamageWriteoff,
  executeRecordManualStockAdjustment,
  executeRecordStockReceipt,
  type InventoryActionResult,
  type InventoryHandlerDeps,
  type InventoryMutationData,
} from "@/lib/inventory/handlers";
import type { SerializedWarehouse } from "@/lib/inventory/serializers";

export type { InventoryActionResult, InventoryMutationData };

function revalidateInventoryPaths(): void {
  revalidatePath("/");
  revalidatePath("/inventory");
  revalidatePath("/inventory/movements");
  revalidatePath("/products");
}

const SERVER_DEPS: InventoryHandlerDeps = {
  requireWorkspace,
  ensureWorkspaceWarehouse,
  importOpeningStock,
  recordStockReceipt,
  recordManualStockAdjustment,
  recordDamageCorrection,
  recordDamageWriteoff,
  adjustSafetyStock,
  revalidateInventoryPaths,
};

export async function ensureWarehouseAction(
  input: EnsureWarehouseInput = {}
): Promise<InventoryActionResult<SerializedWarehouse>> {
  return executeEnsureWarehouse(input, SERVER_DEPS);
}

export async function importOpeningStockAction(
  input: OpeningStockInput
): Promise<InventoryActionResult<InventoryMutationData>> {
  return executeImportOpeningStock(input, SERVER_DEPS);
}

export async function recordStockReceiptAction(
  input: StockReceiptInput
): Promise<InventoryActionResult<InventoryMutationData>> {
  return executeRecordStockReceipt(input, SERVER_DEPS);
}

export async function recordManualStockAdjustmentAction(
  input: ManualStockAdjustmentInput
): Promise<InventoryActionResult<InventoryMutationData>> {
  return executeRecordManualStockAdjustment(input, SERVER_DEPS);
}

export async function recordDamageCorrectionAction(
  input: DamageCorrectionInput
): Promise<InventoryActionResult<InventoryMutationData>> {
  return executeRecordDamageCorrection(input, SERVER_DEPS);
}

export async function recordDamageWriteoffAction(
  input: DamageWriteoffInput
): Promise<InventoryActionResult<InventoryMutationData>> {
  return executeRecordDamageWriteoff(input, SERVER_DEPS);
}

export async function adjustSafetyStockAction(
  input: SafetyStockAdjustmentInput
): Promise<InventoryActionResult<InventoryMutationData>> {
  return executeAdjustSafetyStock(input, SERVER_DEPS);
}
