import {
  DomainServiceError,
  type TenantContext,
  type adjustSafetyStock,
  type ensureWorkspaceWarehouse,
  type importOpeningStock,
  type recordDamageCorrection,
  type recordDamageWriteoff,
  type recordManualStockAdjustment,
  type recordStockReceipt,
} from "@oms/database";
import {
  damageCorrectionInputSchema,
  damageWriteoffInputSchema,
  ensureWarehouseSchema,
  manualStockAdjustmentInputSchema,
  openingStockInputSchema,
  safetyStockAdjustmentInputSchema,
  stockReceiptInputSchema,
  type DamageCorrectionInput,
  type DamageWriteoffInput,
  type EnsureWarehouseInput,
  type ManualStockAdjustmentInput,
  type OpeningStockInput,
  type SafetyStockAdjustmentInput,
  type StockReceiptInput,
} from "@oms/shared";
import {
  serializeInventoryMovement,
  serializeWarehouse,
  type SerializedInventoryMovement,
  type SerializedWarehouse,
} from "./serializers";

export interface InventoryActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface InventoryMutationData {
  movement: SerializedInventoryMovement;
  onHandQty: number;
  reservedQty: number;
  damagedQty: number;
  safetyStockQty: number;
}

export interface InventoryHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: TenantContext }>;
  ensureWorkspaceWarehouse: typeof ensureWorkspaceWarehouse;
  importOpeningStock: typeof importOpeningStock;
  recordStockReceipt: typeof recordStockReceipt;
  recordManualStockAdjustment: typeof recordManualStockAdjustment;
  recordDamageCorrection: typeof recordDamageCorrection;
  recordDamageWriteoff: typeof recordDamageWriteoff;
  adjustSafetyStock: typeof adjustSafetyStock;
  revalidateInventoryPaths: () => void;
}

export function toInventoryActionError(
  err: unknown,
  fallbackMessage: string
): InventoryActionResult<never> {
  if (err instanceof DomainServiceError) {
    return {
      success: false,
      error: err.message,
      code: err.reason ?? err.code,
    };
  }
  if (
    err &&
    typeof err === "object" &&
    "errors" in err &&
    Array.isArray((err as { errors: unknown[] }).errors) &&
    typeof (err as { errors: unknown[] }).errors[0] === "string"
  ) {
    return {
      success: false,
      error: (err as { errors: string[] }).errors[0],
      code: "VALIDATION_ERROR",
    };
  }
  return {
    success: false,
    error: fallbackMessage,
    code: "INTERNAL_ERROR",
  };
}

export async function executeEnsureWarehouse(
  input: EnsureWarehouseInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<SerializedWarehouse>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await ensureWarehouseSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as EnsureWarehouseInput;

    const result = await deps.ensureWorkspaceWarehouse(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Workspace warehouse initialized.",
      data: serializeWarehouse(result.warehouse),
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to initialize warehouse.");
  }
}

export async function executeImportOpeningStock(
  input: OpeningStockInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<InventoryMutationData>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await openingStockInputSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as OpeningStockInput;

    const result = await deps.importOpeningStock(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Opening stock recorded.",
      data: {
        movement: serializeInventoryMovement(result.openingMovement),
        onHandQty: result.balance.onHandQty,
        reservedQty: result.balance.reservedQty,
        damagedQty: result.balance.damagedQty,
        safetyStockQty: result.balance.safetyStockQty,
      },
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to record opening stock.");
  }
}

export async function executeRecordStockReceipt(
  input: StockReceiptInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<InventoryMutationData>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await stockReceiptInputSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as StockReceiptInput;

    const result = await deps.recordStockReceipt(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Stock receipt recorded.",
      data: {
        movement: serializeInventoryMovement(result.movement),
        onHandQty: result.balance.onHandQty,
        reservedQty: result.balance.reservedQty,
        damagedQty: result.balance.damagedQty,
        safetyStockQty: result.balance.safetyStockQty,
      },
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to record stock receipt.");
  }
}

export async function executeRecordManualStockAdjustment(
  input: ManualStockAdjustmentInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<InventoryMutationData>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await manualStockAdjustmentInputSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as ManualStockAdjustmentInput;

    const result = await deps.recordManualStockAdjustment(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Manual stock adjustment recorded.",
      data: {
        movement: serializeInventoryMovement(result.movement),
        onHandQty: result.balance.onHandQty,
        reservedQty: result.balance.reservedQty,
        damagedQty: result.balance.damagedQty,
        safetyStockQty: result.balance.safetyStockQty,
      },
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to record manual adjustment.");
  }
}

export async function executeRecordDamageCorrection(
  input: DamageCorrectionInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<InventoryMutationData>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await damageCorrectionInputSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as DamageCorrectionInput;

    const result = await deps.recordDamageCorrection(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Damage correction recorded.",
      data: {
        movement: serializeInventoryMovement(result.movement),
        onHandQty: result.balance.onHandQty,
        reservedQty: result.balance.reservedQty,
        damagedQty: result.balance.damagedQty,
        safetyStockQty: result.balance.safetyStockQty,
      },
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to record damage correction.");
  }
}

export async function executeRecordDamageWriteoff(
  input: DamageWriteoffInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<InventoryMutationData>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await damageWriteoffInputSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as DamageWriteoffInput;

    const result = await deps.recordDamageWriteoff(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Damage write-off recorded.",
      data: {
        movement: serializeInventoryMovement(result.onHandMovement),
        onHandQty: result.balance.onHandQty,
        reservedQty: result.balance.reservedQty,
        damagedQty: result.balance.damagedQty,
        safetyStockQty: result.balance.safetyStockQty,
      },
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to record damage write-off.");
  }
}

export async function executeAdjustSafetyStock(
  input: SafetyStockAdjustmentInput,
  deps: InventoryHandlerDeps
): Promise<InventoryActionResult<InventoryMutationData>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await safetyStockAdjustmentInputSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as SafetyStockAdjustmentInput;

    const result = await deps.adjustSafetyStock(session.tenantContext, dto);
    deps.revalidateInventoryPaths();
    return {
      success: true,
      message: "Safety stock updated.",
      data: {
        movement: serializeInventoryMovement(result.movement),
        onHandQty: result.balance.onHandQty,
        reservedQty: result.balance.reservedQty,
        damagedQty: result.balance.damagedQty,
        safetyStockQty: result.balance.safetyStockQty,
      },
    };
  } catch (err: unknown) {
    return toInventoryActionError(err, "Failed to update safety stock.");
  }
}
