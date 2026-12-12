export type InventoryFormOperation =
  | "OPENING_STOCK"
  | "STOCK_RECEIPT"
  | "MANUAL_ADJUSTMENT"
  | "DAMAGE_CORRECTION"
  | "DAMAGE_WRITEOFF"
  | "SAFETY_STOCK";

export interface InventoryOperationDraftInput {
  operation: InventoryFormOperation;
  warehouseId?: string;
  productVariantId: string;
  qtyInput: string;
  safetyInitInput: string;
  notes: string;
}

export interface InventoryDraftKeyState {
  signature: string;
  idempotencyKey: string;
}

export function normalizeInventoryOperationNotes(
  operation: InventoryFormOperation,
  notes: string
): string | null | undefined {
  if (operation === "OPENING_STOCK") {
    return undefined;
  }
  return notes.trim() || null;
}

export function buildInventoryDraftSignature(
  input: InventoryOperationDraftInput
): string {
  const normalizedNotes = normalizeInventoryOperationNotes(
    input.operation,
    input.notes
  );
  return JSON.stringify({
    operation: input.operation,
    warehouseId: input.warehouseId ?? null,
    productVariantId: input.productVariantId,
    qty: input.qtyInput.trim(),
    safetyStock:
      input.operation === "OPENING_STOCK" ? input.safetyInitInput.trim() : null,
    notes: normalizedNotes ?? null,
  });
}

export function resolveInventoryDraftIdempotencyKey(
  currentDraft: InventoryDraftKeyState | null,
  input: InventoryOperationDraftInput,
  generateKey: (operation: InventoryFormOperation) => string
): InventoryDraftKeyState {
  const signature = buildInventoryDraftSignature(input);
  if (currentDraft && currentDraft.signature === signature) {
    return currentDraft;
  }
  return {
    signature,
    idempotencyKey: generateKey(input.operation),
  };
}
