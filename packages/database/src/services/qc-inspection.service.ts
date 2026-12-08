import { createHash } from "node:crypto";
import type {
  InventoryMovement,
  Order,
  OrderItem,
  Prisma,
  QCEvidence,
  QcDisposition,
  RejectedCustodyStatus,
  ReturnInspection,
  ReturnInspectionDispatchAllocation,
  ReturnInspectionMovement,
  ReturnItem,
  ReturnRequest,
  ShipmentDispatchItem,
} from "@prisma/client";
import {
  PHASE_3_5_AUDIT_ACTIONS,
  QC_EVIDENCE_LIMITS,
  getQcEvidenceSignedUrlInputSchema,
  recordRejectedClaimCustodyOutcomeInputSchema,
  recordReturnInspectionInputSchema,
  reverseReturnInspectionInputSchema,
  uploadQcEvidenceInputSchema,
  type GetQcEvidenceSignedUrlInput,
  type RecordRejectedClaimCustodyOutcomeInput,
  type RecordReturnInspectionInput,
  type ReverseReturnInspectionInput,
  type UploadQcEvidenceInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  IdempotencyConflictError,
  createAuditLogIdempotencyResolver,
  withIdempotency,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  InvalidInventoryInvariantError,
  ProviderUnavailableError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
  resolveWorkspaceWarehouseInTx,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import {
  applyReturnQcDispositionMovementsInTx,
  applyReturnQcReversalMovementsInTx,
  ensureAndLockInventoryBalanceInTx,
} from "./inventory-ledger.service";

export type AllowedQcEvidenceMimeType = (typeof QC_EVIDENCE_LIMITS.ALLOWED_MIME_TYPES)[number];

export interface QcEvidenceStorageAdapter {
  uploadObject(params: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<void>;
  createSignedUrl(params: {
    bucket: string;
    path: string;
    expiresInSeconds: number;
  }): Promise<string>;
  deleteObject(params: { bucket: string; path: string }): Promise<void>;
}

export interface ReturnInspectionWithDetails extends ReturnInspection {
  movements: ReturnInspectionMovement[];
  dispatchAllocations: ReturnInspectionDispatchAllocation[];
  qcEvidence: QCEvidence[];
}

export interface ReturnInspectionMutationResult {
  idempotent: boolean;
  inspection: ReturnInspectionWithDetails;
  returnItem: ReturnItem;
  returnRequest: ReturnRequest;
}

export interface QcEvidenceUploadResult {
  idempotent: boolean;
  evidence: QCEvidence;
}

export interface QcEvidenceSignedUrlResult {
  qcEvidenceId: string;
  signedUrl: string;
  expiresInSeconds: number;
  mimeType: string;
  fileSizeBytes: number;
}

const MIME_TO_EXTENSION: Record<AllowedQcEvidenceMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

/**
 * Validates file magic bytes strictly against the declared MIME type so spoofed
 * client MIME headers are rejected fail-closed.
 */
export function detectQcEvidenceMimeFromMagicBytes(
  bytes: Uint8Array
): AllowedQcEvidenceMimeType | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  return null;
}

export function validateQcEvidenceBinary(params: {
  bytes: Uint8Array;
  declaredMimeType: AllowedQcEvidenceMimeType;
  declaredFileSizeBytes: number;
}): { sha256Hex: string; verifiedMimeType: AllowedQcEvidenceMimeType } {
  const { bytes, declaredMimeType, declaredFileSizeBytes } = params;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= 0) {
    throw new DomainValidationError("QC evidence binary payload must be non-empty");
  }
  if (bytes.byteLength > QC_EVIDENCE_LIMITS.MAX_FILE_BYTES) {
    throw new DomainValidationError(
      `QC evidence binary exceeds ${QC_EVIDENCE_LIMITS.MAX_FILE_BYTES} bytes limit`
    );
  }
  if (bytes.byteLength !== declaredFileSizeBytes) {
    throw new DomainValidationError(
      `Declared fileSizeBytes (${declaredFileSizeBytes}) does not match actual binary length (${bytes.byteLength})`
    );
  }
  const detectedMime = detectQcEvidenceMimeFromMagicBytes(bytes);
  if (!detectedMime || detectedMime !== declaredMimeType) {
    throw new DomainValidationError(
      `File signature does not match declared MIME type ${declaredMimeType}`,
      "QC_EVIDENCE_MAGIC_BYTE_MISMATCH"
    );
  }
  const sha256Hex = createHash("sha256").update(bytes).digest("hex");
  return { sha256Hex, verifiedMimeType: detectedMime };
}

function getSupabaseStorageConfig(): { baseUrl: string; serviceRoleKey: string } {
  const baseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!baseUrl || !serviceRoleKey) {
    throw new ProviderUnavailableError(
      "Supabase Storage configuration is unavailable for oms-qc-evidence",
      "QC_EVIDENCE_STORAGE_UNAVAILABLE"
    );
  }
  return { baseUrl, serviceRoleKey };
}

function encodeStoragePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function createDefaultSupabaseQcEvidenceStorage(): QcEvidenceStorageAdapter {
  return {
    async uploadObject({ bucket, path, bytes, contentType }) {
      const { baseUrl, serviceRoleKey } = getSupabaseStorageConfig();
      const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(path)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
          "Content-Type": contentType,
          "x-upsert": "false",
        },
        body: Buffer.from(bytes),
      });
      if (!res.ok) {
        throw new ProviderUnavailableError(
          `Supabase Storage upload failed with status ${res.status}`,
          "QC_EVIDENCE_STORAGE_UPLOAD_FAILED"
        );
      }
    },
    async createSignedUrl({ bucket, path, expiresInSeconds }) {
      const { baseUrl, serviceRoleKey } = getSupabaseStorageConfig();
      const url = `${baseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodeStoragePath(path)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expiresIn: expiresInSeconds }),
      });
      if (!res.ok) {
        throw new ProviderUnavailableError(
          `Supabase Storage signed URL generation failed with status ${res.status}`,
          "QC_EVIDENCE_SIGNED_URL_FAILED"
        );
      }
      const data = (await res.json()) as { signedURL?: string; signedUrl?: string };
      const rel = data.signedURL ?? data.signedUrl;
      if (!rel || typeof rel !== "string") {
        throw new ProviderUnavailableError(
          "Supabase Storage did not return a signed URL",
          "QC_EVIDENCE_SIGNED_URL_FAILED"
        );
      }
      if (rel.startsWith("http://") || rel.startsWith("https://")) {
        return rel;
      }
      return `${baseUrl}/storage/v1${rel.startsWith("/") ? rel : `/${rel}`}`;
    },
    async deleteObject({ bucket, path }) {
      const { baseUrl, serviceRoleKey } = getSupabaseStorageConfig();
      const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(path)}`;
      const res = await fetch(url, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
        },
      });
      if (!res.ok && res.status !== 404) {
        throw new ProviderUnavailableError(
          `Supabase Storage compensating delete failed with status ${res.status}`,
          "QC_EVIDENCE_STORAGE_CLEANUP_FAILED"
        );
      }
    },
  };
}

async function fetchHydratedInspection(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  inspectionId: string
): Promise<ReturnInspectionWithDetails> {
  const row = await tx.returnInspection.findUnique({
    where: { workspaceId_id: { workspaceId, id: inspectionId } },
    include: {
      movements: { orderBy: { id: "asc" } },
      dispatchAllocations: { orderBy: { allocationSeq: "asc" } },
      qcEvidence: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!row) {
    throw new DomainNotFoundError("ReturnInspection not found in workspace", "RETURN_INSPECTION_NOT_FOUND");
  }
  return row;
}

/**
 * Batch 3 Operation 1: Record QC Inspection & Atomic Inventory Disposition (§5.1–§5.4).
 * Lock sequence (§8.2):
 * `InventoryBalance -> Order -> OrderItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> ReturnInspection -> ReturnInspectionMovement -> ReturnInspectionDispatchAllocation -> AuditLog`.
 */
export async function recordReturnInspection(
  ctx: TenantContext,
  input: RecordReturnInspectionInput
): Promise<ReturnInspectionMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(recordReturnInspectionInputSchema, input);

  const disposition = dto.disposition as QcDisposition;
  const effectiveCustodyStatus: RejectedCustodyStatus | null =
    disposition === "CLAIM_REJECTED"
      ? ((dto.rejectedCustodyStatus as RejectedCustodyStatus | undefined) ?? "HELD_REJECTED_CUSTODY")
      : null;

  if (disposition !== "CLAIM_REJECTED" && dto.rejectedCustodyStatus) {
    throw new DomainValidationError(
      "rejectedCustodyStatus may only be set when disposition is CLAIM_REJECTED"
    );
  }

  try {
    // Idempotent outside-tx check
    const existingOutside = await prisma.returnInspection.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
      include: {
        movements: { orderBy: { id: "asc" } },
        dispatchAllocations: { orderBy: { allocationSeq: "asc" } },
        qcEvidence: { orderBy: { createdAt: "asc" } },
        returnItem: {
          include: {
            returnRequest: true,
          },
        },
      },
    });
    if (existingOutside) {
      if (
        existingOutside.workspaceId !== tenantCtx.workspaceId ||
        existingOutside.returnItemId !== dto.returnItemId ||
        existingOutside.disposition !== disposition ||
        existingOutside.inspectedQty !== dto.inspectedQty
      ) {
        throw new IdempotencyConflictError(
          "AUDIT_LOG",
          "ReturnInspection idempotencyKey already exists with different parameters"
        );
      }
      const { returnItem, ...inspection } = existingOutside;
      const { returnRequest, ...cleanReturnItem } = returnItem;
      return {
        idempotent: true,
        inspection,
        returnItem: cleanReturnItem,
        returnRequest,
      };
    }

    // Read-only lineage lookup outside locks so InventoryBalance -> Order -> OrderItem is locked first
    const preReturnItem = await prisma.returnItem.findUnique({
      where: {
        workspaceId_id: {
          workspaceId: tenantCtx.workspaceId,
          id: dto.returnItemId,
        },
      },
      include: {
        returnRequest: {
          select: { id: true, workspaceId: true, orderId: true },
        },
        orderItem: {
          select: { id: true, orderId: true, productVariantId: true, estimatedUnitCostSnapshot: true },
        },
      },
    });
    if (!preReturnItem || !preReturnItem.orderItem.productVariantId) {
      throw new DomainNotFoundError(
        "ReturnItem or mapped ProductVariant not found in workspace",
        "RETURN_ITEM_NOT_FOUND"
      );
    }

    const preOrderId = preReturnItem.orderItem.orderId;
    const preOrderItemId = preReturnItem.orderItemId;
    const preVariantId = preReturnItem.orderItem.productVariantId;
    const preReturnRequestId = preReturnItem.returnRequestId;

    let inTxIdempotent = false;
    const txOutcome = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;

        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          dto.warehouseId
        );

        // 1. InventoryBalance
        let lockedBalance = await ensureAndLockInventoryBalanceInTx(
          tx,
          tenantCtx.workspaceId,
          warehouse.id,
          preVariantId
        );

        // 2. Order -> OrderItem
        const lockedOrders = await tx.$queryRaw<Order[]>`
          SELECT * FROM "Order"
          WHERE "workspaceId" = ${tenantCtx.workspaceId} AND "id" = ${preOrderId}
          FOR UPDATE
        `;
        if (!lockedOrders[0]) {
          throw new DomainNotFoundError("Order not found in workspace", "ORDER_NOT_FOUND");
        }
        const lockedOrderItems = await tx.$queryRaw<OrderItem[]>`
          SELECT * FROM "OrderItem"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "orderId" = ${preOrderId}
            AND "id" = ${preOrderItemId}
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        const lockedOi = lockedOrderItems[0];
        if (!lockedOi || lockedOi.productVariantId !== preVariantId) {
          throw new DomainConflictError(
            "OrderItem variant lineage changed concurrently; please retry",
            "ORDER_ITEM_LINEAGE_CHANGED"
          );
        }

        // 3. ShipmentDispatchItem (ASC) for this OrderItem
        const dispatchRows = await tx.$queryRaw<ShipmentDispatchItem[]>`
          SELECT * FROM "ShipmentDispatchItem"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "orderItemId" = ${lockedOi.id}
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        // 4. ReturnRequest -> ReturnItem (ASC)
        const lockedReqs = await tx.$queryRaw<ReturnRequest[]>`
          SELECT * FROM "ReturnRequest"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${preReturnRequestId}
          FOR UPDATE
        `;
        const lockedReq = lockedReqs[0];
        if (!lockedReq) {
          throw new DomainNotFoundError("ReturnRequest not found in workspace", "RETURN_REQUEST_NOT_FOUND");
        }
        const lockedReturnItems = await tx.$queryRaw<ReturnItem[]>`
          SELECT * FROM "ReturnItem"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "returnRequestId" = ${lockedReq.id}
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        const lockedRi = lockedReturnItems.find((ri) => ri.id === dto.returnItemId);
        if (!lockedRi || lockedRi.orderItemId !== lockedOi.id) {
          throw new DomainNotFoundError("ReturnItem not found in workspace", "RETURN_ITEM_NOT_FOUND");
        }

        // Re-check idempotencyKey under held locks
        const existingInTx = await tx.returnInspection.findUnique({
          where: { idempotencyKey: dto.idempotencyKey },
        });
        if (existingInTx) {
          if (
            existingInTx.workspaceId !== tenantCtx.workspaceId ||
            existingInTx.returnItemId !== dto.returnItemId ||
            existingInTx.disposition !== disposition ||
            existingInTx.inspectedQty !== dto.inspectedQty
          ) {
            throw new IdempotencyConflictError(
              "AUDIT_LOG",
              "ReturnInspection idempotencyKey already exists with different parameters"
            );
          }
          inTxIdempotent = true;
          const hydrated = await fetchHydratedInspection(tx, tenantCtx.workspaceId, existingInTx.id);
          return { inspection: hydrated, returnItem: lockedRi, returnRequest: lockedReq };
        }

        // Lifecycle & quantity conservation guards
        if (
          lockedReq.status !== "RECEIVED" &&
          lockedReq.status !== "QC_IN_PROGRESS" &&
          lockedReq.status !== "QC_COMPLETED"
        ) {
          throw new DomainConflictError(
            `Cannot record QC inspection while ReturnRequest is in status ${lockedReq.status}`,
            "INVALID_RETURN_REQUEST_STATE"
          );
        }

        const alreadyInspectedQty =
          lockedRi.restockedQty +
          lockedRi.damagedQty +
          lockedRi.rejectedQty +
          lockedRi.scrappedQty;
        const pendingQcQty = lockedRi.receivedQty - alreadyInspectedQty;
        if (dto.inspectedQty > pendingQcQty) {
          throw new DomainConflictError(
            `Inspected quantity (${dto.inspectedQty}) exceeds pending received quantity (${pendingQcQty})`,
            "QC_INSPECTION_EXCEEDS_RECEIVED"
          );
        }

        // §5.4 Dispatch cost capacity attribution
        const originalDispatches = dispatchRows.filter((d) => d.entryType === "DISPATCH");
        const reversalsByParent = new Map<string, number>();
        for (const row of dispatchRows) {
          if (row.entryType === "REVERSAL" && row.parentDispatchItemId) {
            reversalsByParent.set(
              row.parentDispatchItemId,
              (reversalsByParent.get(row.parentDispatchItemId) ?? 0) + row.dispatchQty
            );
          }
        }

        const allocationsToCreate: Array<{
          shipmentDispatchItemId: string;
          allocationSeq: number;
          allocatedQty: number;
          unitCostSnapshot: Prisma.Decimal;
        }> = [];
        let costAttributionSource = "FALLBACK_ESTIMATED_COST";

        if (originalDispatches.length > 0) {
          const origIds = originalDispatches.map((d) => d.id);
          const existingActiveAllocations = await tx.$queryRaw<
            Array<{ shipmentDispatchItemId: string; allocatedQty: number }>
          >`
            SELECT a."shipmentDispatchItemId", a."allocatedQty"
            FROM "ReturnInspectionDispatchAllocation" a
            JOIN "ReturnInspection" i
              ON i."workspaceId" = a."workspaceId" AND i."id" = a."returnInspectionId"
            WHERE a."workspaceId" = ${tenantCtx.workspaceId}
              AND a."shipmentDispatchItemId" = ANY(${origIds}::text[])
              AND i."status" = 'ACTIVE'
            ORDER BY a."id" ASC
            FOR UPDATE OF a
          `;

          const allocatedByDispatch = new Map<string, number>();
          for (const alloc of existingActiveAllocations) {
            allocatedByDispatch.set(
              alloc.shipmentDispatchItemId,
              (allocatedByDispatch.get(alloc.shipmentDispatchItemId) ?? 0) + alloc.allocatedQty
            );
          }

          let remainingToAllocate = dto.inspectedQty;
          let seq = 1;
          for (const disp of originalDispatches) {
            if (remainingToAllocate === 0) break;
            const netDispatch = disp.dispatchQty - (reversalsByParent.get(disp.id) ?? 0);
            const usedAttr = allocatedByDispatch.get(disp.id) ?? 0;
            const avail = Math.max(0, netDispatch - usedAttr);
            if (avail > 0) {
              const take = Math.min(remainingToAllocate, avail);
              allocationsToCreate.push({
                shipmentDispatchItemId: disp.id,
                allocationSeq: seq,
                allocatedQty: take,
                unitCostSnapshot: disp.dispatchUnitCostSnapshot,
              });
              seq += 1;
              remainingToAllocate -= take;
            }
          }

          if (remainingToAllocate > 0) {
            throw new DomainConflictError(
              `Insufficient dispatch cost attribution capacity: ${remainingToAllocate} units unattributable`,
              "INSUFFICIENT_DISPATCH_COST_CAPACITY"
            );
          }
          costAttributionSource = "DISPATCH_ALLOCATION";
        }

        const inspection = await tx.returnInspection.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            returnItemId: lockedRi.id,
            warehouseId: warehouse.id,
            productVariantId: preVariantId,
            disposition,
            status: "ACTIVE",
            inspectedQty: dto.inspectedQty,
            rejectedCustodyStatus: effectiveCustodyStatus,
            costAttributionSource,
            notes: dto.notes ?? null,
            idempotencyKey: dto.idempotencyKey,
            inspectedById: tenantCtx.actorId,
          },
        });

        for (const alloc of allocationsToCreate) {
          await tx.returnInspectionDispatchAllocation.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              returnInspectionId: inspection.id,
              shipmentDispatchItemId: alloc.shipmentDispatchItemId,
              allocationSeq: alloc.allocationSeq,
              allocatedQty: alloc.allocatedQty,
              unitCostSnapshot: alloc.unitCostSnapshot,
            },
          });
        }

        // Post atomic Batch 1 ledger movements & insert ReturnInspectionMovement links
        const ledgerRes = await applyReturnQcDispositionMovementsInTx(tx, tenantCtx, lockedBalance, {
          warehouseId: warehouse.id,
          productVariantId: preVariantId,
          returnInspectionId: inspection.id,
          disposition,
          qty: dto.inspectedQty,
          idempotencyKey: `qc:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          sourceEventId: inspection.id,
          notes: dto.notes ?? null,
        });
        lockedBalance = ledgerRes.balance;

        for (const mov of ledgerRes.movements) {
          await tx.returnInspectionMovement.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              returnInspectionId: inspection.id,
              inventoryMovementId: mov.id,
              movementRole: "ORIGINAL",
            },
          });
        }

        // Update ReturnItem disposition counters
        const nextRestocked =
          lockedRi.restockedQty + (disposition === "RESTOCK" ? dto.inspectedQty : 0);
        const nextDamaged =
          lockedRi.damagedQty +
          (disposition === "DAMAGED" || disposition === "REPAIR" || disposition === "QUARANTINE"
            ? dto.inspectedQty
            : 0);
        const nextScrapped =
          lockedRi.scrappedQty + (disposition === "SCRAP" ? dto.inspectedQty : 0);
        const nextRejected =
          lockedRi.rejectedQty + (disposition === "CLAIM_REJECTED" ? dto.inspectedQty : 0);

        const updatedRi = await tx.returnItem.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: lockedRi.id } },
          data: {
            restockedQty: nextRestocked,
            damagedQty: nextDamaged,
            scrappedQty: nextScrapped,
            rejectedQty: nextRejected,
          },
        });

        // Sync ReturnRequest QC status
        const allItemsCompleted = lockedReturnItems.every((ri) => {
          const item = ri.id === updatedRi.id ? updatedRi : ri;
          const processed =
            item.restockedQty + item.damagedQty + item.rejectedQty + item.scrappedQty;
          return processed === item.receivedQty;
        });
        const nextReqStatus = allItemsCompleted ? "QC_COMPLETED" : "QC_IN_PROGRESS";
        const updatedReq = await tx.returnRequest.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: lockedReq.id } },
          data: { status: nextReqStatus },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_5_AUDIT_ACTIONS.RETURN_INSPECTION_RECORDED,
          resource: "ReturnInspection",
          resourceId: inspection.id,
          idempotencyKey: `qc:insp:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            returnItemId: lockedRi.id,
            returnRequestId: lockedReq.id,
            disposition,
            inspectedQty: dto.inspectedQty,
            costAttributionSource,
            movementIds: ledgerRes.movements.map((m) => m.id),
          },
        });

        const hydrated = await fetchHydratedInspection(tx, tenantCtx.workspaceId, inspection.id);
        return { inspection: hydrated, returnItem: updatedRi, returnRequest: updatedReq };
      })
    );

    return {
      idempotent: inTxIdempotent,
      ...txOutcome,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 2: Safe QC Inspection Reversal (§5.2 & §5.3).
 * Verifies complete deterministic full-vector ledger replay before reversing.
 */
export async function reverseReturnInspection(
  ctx: TenantContext,
  input: ReverseReturnInspectionInput
): Promise<ReturnInspectionMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reverseReturnInspectionInputSchema, input);

  const auditIdempotencyKey = `qc:rev:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.RETURN_INSPECTION_REVERSED,
    resource: "ReturnInspection",
    resourceId: dto.returnInspectionId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      returnInspectionId: dto.returnInspectionId,
    },
  };

  try {
    const preInsp = await prisma.returnInspection.findUnique({
      where: {
        workspaceId_id: {
          workspaceId: tenantCtx.workspaceId,
          id: dto.returnInspectionId,
        },
      },
      include: {
        returnItem: {
          include: {
            orderItem: { select: { id: true, orderId: true } },
          },
        },
      },
    });
    if (!preInsp) {
      throw new DomainNotFoundError(
        "ReturnInspection not found in workspace",
        "RETURN_INSPECTION_NOT_FOUND"
      );
    }

    let inTxIdempotent = false;
    let capturedResult: Omit<ReturnInspectionMutationResult, "idempotent"> | null = null;

    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;

            // 1. InventoryBalance
            const lockedBalance = await ensureAndLockInventoryBalanceInTx(
              tx,
              tenantCtx.workspaceId,
              preInsp.warehouseId,
              preInsp.productVariantId
            );

            // 2. Order -> OrderItem
            await tx.$queryRaw<Order[]>`
              SELECT * FROM "Order"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "id" = ${preInsp.returnItem.orderItem.orderId}
              FOR UPDATE
            `;
            await tx.$queryRaw<OrderItem[]>`
              SELECT * FROM "OrderItem"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "id" = ${preInsp.returnItem.orderItemId}
              FOR UPDATE
            `;

            // 3. ReturnRequest -> ReturnItem (ASC) -> ReturnInspection -> ReturnInspectionMovement
            const lockedReqs = await tx.$queryRaw<ReturnRequest[]>`
              SELECT * FROM "ReturnRequest"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "id" = ${preInsp.returnItem.returnRequestId}
              FOR UPDATE
            `;
            const lockedReq = lockedReqs[0]!;
            const lockedReturnItems = await tx.$queryRaw<ReturnItem[]>`
              SELECT * FROM "ReturnItem"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "returnRequestId" = ${lockedReq.id}
              ORDER BY "id" ASC
              FOR UPDATE
            `;
            const lockedRi = lockedReturnItems.find((ri) => ri.id === preInsp.returnItemId)!;

            const lockedInspRows = await tx.$queryRaw<ReturnInspection[]>`
              SELECT * FROM "ReturnInspection"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "id" = ${dto.returnInspectionId}
              FOR UPDATE
            `;
            const lockedInsp = lockedInspRows[0];
            if (!lockedInsp) {
              throw new DomainNotFoundError(
                "ReturnInspection not found in workspace",
                "RETURN_INSPECTION_NOT_FOUND"
              );
            }

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "reverseReturnInspection idempotencyKey payload mismatch"
                );
              }
              inTxIdempotent = true;
              const hydrated = await fetchHydratedInspection(tx, tenantCtx.workspaceId, lockedInsp.id);
              capturedResult = {
                inspection: hydrated,
                returnItem: lockedRi,
                returnRequest: lockedReq,
              };
              return existingAudit;
            }

            if (lockedInsp.status === "REVERSED") {
              throw new DomainConflictError(
                "ReturnInspection is already REVERSED",
                "INSPECTION_ALREADY_REVERSED"
              );
            }
            if (lockedInsp.disposition === "SCRAP") {
              throw new InvalidInventoryInvariantError(
                "SCRAP disposition is irreversible once written off",
                "INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE"
              );
            }
            if (
              lockedInsp.disposition === "CLAIM_REJECTED" &&
              lockedInsp.rejectedCustodyStatus !== "HELD_REJECTED_CUSTODY"
            ) {
              throw new DomainConflictError(
                "Cannot reverse CLAIM_REJECTED inspection after custody outcome transition",
                "CLAIM_REJECTED_CUSTODY_RELEASED"
              );
            }

            const linkRows = await tx.$queryRaw<ReturnInspectionMovement[]>`
              SELECT * FROM "ReturnInspectionMovement"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "returnInspectionId" = ${lockedInsp.id}
              ORDER BY "id" ASC
              FOR UPDATE
            `;
            const originalLinks = linkRows.filter((l) => l.movementRole === "ORIGINAL");

            if (lockedInsp.disposition !== "CLAIM_REJECTED") {
              const origMovIds = originalLinks.map((l) => l.inventoryMovementId);
              const originalMovements = await tx.inventoryMovement.findMany({
                where: {
                  workspaceId: tenantCtx.workspaceId,
                  id: { in: origMovIds },
                },
                orderBy: { id: "asc" },
              });

              const reversalRes = await applyReturnQcReversalMovementsInTx(
                tx,
                tenantCtx,
                lockedBalance,
                {
                  returnInspectionId: lockedInsp.id,
                  disposition: lockedInsp.disposition,
                  inspectedQty: lockedInsp.inspectedQty,
                  originalMovements: originalMovements as InventoryMovement[],
                  idempotencyKey: `qc:rev:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
                  sourceEventId: lockedInsp.id,
                  notes: dto.reason ?? null,
                }
              );

              const linkByOrigMovId = new Map(
                originalLinks.map((l) => [l.inventoryMovementId, l])
              );
              for (const pair of reversalRes.pairs) {
                const origLink = linkByOrigMovId.get(pair.originalMovementId)!;
                await tx.returnInspectionMovement.create({
                  data: {
                    workspaceId: tenantCtx.workspaceId,
                    returnInspectionId: lockedInsp.id,
                    inventoryMovementId: pair.reversalMovement.id,
                    movementRole: "REVERSAL",
                    reversedOriginalLinkId: origLink.id,
                    reversedOriginalRole: "ORIGINAL",
                    reversedOriginalMovementId: origLink.inventoryMovementId,
                  },
                });
              }
            }

            await tx.returnInspection.update({
              where: {
                workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: lockedInsp.id },
              },
              data: {
                status: "REVERSED",
                reversedAt: new Date(),
              },
            });

            const updatedRi = await tx.returnItem.update({
              where: {
                workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: lockedRi.id },
              },
              data: {
                restockedQty:
                  lockedRi.restockedQty -
                  (lockedInsp.disposition === "RESTOCK" ? lockedInsp.inspectedQty : 0),
                damagedQty:
                  lockedRi.damagedQty -
                  (lockedInsp.disposition === "DAMAGED" ||
                  lockedInsp.disposition === "REPAIR" ||
                  lockedInsp.disposition === "QUARANTINE"
                    ? lockedInsp.inspectedQty
                    : 0),
                rejectedQty:
                  lockedRi.rejectedQty -
                  (lockedInsp.disposition === "CLAIM_REJECTED" ? lockedInsp.inspectedQty : 0),
              },
            });

            const anyProcessedRemaining = lockedReturnItems.some((ri) => {
              const item = ri.id === updatedRi.id ? updatedRi : ri;
              return (
                item.restockedQty + item.damagedQty + item.rejectedQty + item.scrappedQty > 0
              );
            });
            const updatedReq = await tx.returnRequest.update({
              where: {
                workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: lockedReq.id },
              },
              data: {
                status: anyProcessedRemaining ? "QC_IN_PROGRESS" : "RECEIVED",
              },
            });

            const audit = await recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.RETURN_INSPECTION_REVERSED,
              resource: "ReturnInspection",
              resourceId: lockedInsp.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                ...(dto.reason ? { reason: dto.reason } : {}),
              },
            });

            const hydrated = await fetchHydratedInspection(tx, tenantCtx.workspaceId, lockedInsp.id);
            capturedResult = {
              inspection: hydrated,
              returnItem: updatedRi,
              returnRequest: updatedReq,
            };
            return audit;
          })
        ),
    });

    const finalCaptured = capturedResult as Omit<ReturnInspectionMutationResult, "idempotent"> | null;
    if (!finalCaptured) {
      const hydrated = await prisma.$transaction((tx) =>
        fetchHydratedInspection(tx, tenantCtx.workspaceId, dto.returnInspectionId)
      );
      const ri = await prisma.returnItem.findUniqueOrThrow({
        where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: hydrated.returnItemId } },
      });
      const req = await prisma.returnRequest.findUniqueOrThrow({
        where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: ri.returnRequestId } },
      });
      return {
        idempotent: exec.idempotent || inTxIdempotent,
        inspection: hydrated,
        returnItem: ri,
        returnRequest: req,
      };
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      ...finalCaptured,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 3: Explicit custody outcome for `CLAIM_REJECTED` inspections (§5.5).
 */
export async function recordRejectedClaimCustodyOutcome(
  ctx: TenantContext,
  input: RecordRejectedClaimCustodyOutcomeInput
): Promise<ReturnInspectionMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(recordRejectedClaimCustodyOutcomeInputSchema, input);

  const auditIdempotencyKey = `qc:custody:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.RETURN_REJECTED_CUSTODY_UPDATED,
    resource: "ReturnInspection",
    resourceId: dto.returnInspectionId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      returnInspectionId: dto.returnInspectionId,
      rejectedCustodyStatus: dto.rejectedCustodyStatus,
    },
  };

  try {
    let inTxIdempotent = false;
    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            const rows = await tx.$queryRaw<ReturnInspection[]>`
              SELECT * FROM "ReturnInspection"
              WHERE "workspaceId" = ${tenantCtx.workspaceId}
                AND "id" = ${dto.returnInspectionId}
              FOR UPDATE
            `;
            const insp = rows[0];
            if (!insp) {
              throw new DomainNotFoundError(
                "ReturnInspection not found in workspace",
                "RETURN_INSPECTION_NOT_FOUND"
              );
            }

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "recordRejectedClaimCustodyOutcome idempotencyKey mismatch"
                );
              }
              inTxIdempotent = true;
              return existingAudit;
            }

            if (insp.status !== "ACTIVE" || insp.disposition !== "CLAIM_REJECTED") {
              throw new DomainConflictError(
                "Rejected custody outcome applies only to ACTIVE CLAIM_REJECTED inspections",
                "INVALID_REJECTED_CUSTODY_TARGET"
              );
            }
            if (insp.rejectedCustodyStatus !== "HELD_REJECTED_CUSTODY") {
              throw new DomainConflictError(
                `Custody outcome already finalized as ${insp.rejectedCustodyStatus}`,
                "REJECTED_CUSTODY_ALREADY_FINALIZED"
              );
            }

            await tx.returnInspection.update({
              where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: insp.id } },
              data: {
                rejectedCustodyStatus: dto.rejectedCustodyStatus as RejectedCustodyStatus,
              },
            });

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.RETURN_REJECTED_CUSTODY_UPDATED,
              resource: "ReturnInspection",
              resourceId: insp.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                ...(dto.notes ? { notes: dto.notes } : {}),
              },
            });
          })
        ),
    });

    const hydrated = await prisma.$transaction((tx) =>
      fetchHydratedInspection(tx, tenantCtx.workspaceId, dto.returnInspectionId)
    );
    const ri = await prisma.returnItem.findUniqueOrThrow({
      where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: hydrated.returnItemId } },
    });
    const req = await prisma.returnRequest.findUniqueOrThrow({
      where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: ri.returnRequestId } },
    });

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      inspection: hydrated,
      returnItem: ri,
      returnRequest: req,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 4: Private `oms-qc-evidence` Upload (5 MB + MIME + Magic-Byte Check, D3.5-3).
 */
export async function uploadQcEvidence(
  ctx: TenantContext,
  input: UploadQcEvidenceInput,
  bytes: Uint8Array,
  storageAdapter: QcEvidenceStorageAdapter = createDefaultSupabaseQcEvidenceStorage()
): Promise<QcEvidenceUploadResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(uploadQcEvidenceInputSchema, input);

  const { sha256Hex, verifiedMimeType } = validateQcEvidenceBinary({
    bytes,
    declaredMimeType: dto.mimeType as AllowedQcEvidenceMimeType,
    declaredFileSizeBytes: dto.fileSizeBytes,
  });

  const ext = MIME_TO_EXTENSION[verifiedMimeType];
  const storageBucket = QC_EVIDENCE_LIMITS.BUCKET_NAME;
  const storagePath = `${tenantCtx.workspaceId}/${dto.returnInspectionId}/${sha256Hex}.${ext}`;
  const auditIdempotencyKey = `qc:ev:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;

  try {
    const existingAudit = await prisma.auditLog.findUnique({
      where: { idempotencyKey: auditIdempotencyKey },
    });
    if (existingAudit && existingAudit.resourceId) {
      if (existingAudit.workspaceId !== tenantCtx.workspaceId) {
        throw new IdempotencyConflictError("AUDIT_LOG", "Cross-workspace QC evidence key collision");
      }
      const existingEv = await prisma.qCEvidence.findUnique({
        where: {
          workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: existingAudit.resourceId },
        },
      });
      if (existingEv) {
        return { idempotent: true, evidence: existingEv };
      }
    }

    const insp = await prisma.returnInspection.findUnique({
      where: {
        workspaceId_id: {
          workspaceId: tenantCtx.workspaceId,
          id: dto.returnInspectionId,
        },
      },
      select: { id: true, workspaceId: true },
    });
    if (!insp) {
      throw new DomainNotFoundError(
        "ReturnInspection not found in workspace",
        "RETURN_INSPECTION_NOT_FOUND"
      );
    }

    await storageAdapter.uploadObject({
      bucket: storageBucket,
      path: storagePath,
      bytes,
      contentType: verifiedMimeType,
    });

    let storageCleanupError: string | null = null;
    try {
      const created = await prisma.$transaction(async (tx) => {
        const ev = await tx.qCEvidence.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            returnInspectionId: insp.id,
            storageBucket,
            storagePath,
            mimeType: verifiedMimeType,
            fileSizeBytes: bytes.byteLength,
            sha256Hex,
            caption: dto.caption ?? null,
            uploadedById: tenantCtx.actorId,
          },
        });
        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_5_AUDIT_ACTIONS.QC_EVIDENCE_UPLOADED,
          resource: "QCEvidence",
          resourceId: ev.id,
          idempotencyKey: auditIdempotencyKey,
          metadata: {
            returnInspectionId: insp.id,
            storageBucket,
            storagePath,
            mimeType: verifiedMimeType,
            fileSizeBytes: bytes.byteLength,
            sha256Hex,
          },
        });
        return ev;
      });
      return { idempotent: false, evidence: created };
    } catch (dbErr) {
      try {
        await storageAdapter.deleteObject({ bucket: storageBucket, path: storagePath });
      } catch (cleanupErr) {
        storageCleanupError =
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        console.error("[qc-evidence] compensating storage cleanup failed", {
          bucket: storageBucket,
          path: storagePath,
          error: storageCleanupError,
        });
      }
      try {
        translateServiceError(dbErr);
      } catch (translatedErr) {
        if (storageCleanupError && translatedErr instanceof Error) {
          (translatedErr as Error & { storageCleanupError?: string }).storageCleanupError =
            storageCleanupError;
        }
        throw translatedErr;
      }
    }
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 5: Workspace-Scoped Short-Lived Signed URL for Private `oms-qc-evidence`.
 */
export async function getQcEvidenceSignedUrl(
  ctx: TenantContext,
  input: GetQcEvidenceSignedUrlInput,
  storageAdapter: QcEvidenceStorageAdapter = createDefaultSupabaseQcEvidenceStorage()
): Promise<QcEvidenceSignedUrlResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(getQcEvidenceSignedUrlInputSchema, input);
  const expiresInSeconds =
    dto.expiresInSeconds ?? QC_EVIDENCE_LIMITS.DEFAULT_SIGNED_URL_TTL_SECONDS;

  try {
    const ev = await prisma.qCEvidence.findUnique({
      where: {
        workspaceId_id: {
          workspaceId: tenantCtx.workspaceId,
          id: dto.qcEvidenceId,
        },
      },
    });
    if (!ev) {
      throw new DomainNotFoundError("QCEvidence not found in workspace", "QC_EVIDENCE_NOT_FOUND");
    }

    const signedUrl = await storageAdapter.createSignedUrl({
      bucket: ev.storageBucket,
      path: ev.storagePath,
      expiresInSeconds,
    });

    await prisma.$transaction((tx) =>
      recordServiceAuditEvent(tx, {
        context: tenantCtx,
        action: PHASE_3_5_AUDIT_ACTIONS.QC_EVIDENCE_SIGNED_URL_ISSUED,
        resource: "QCEvidence",
        resourceId: ev.id,
        idempotencyKey: `qc:sign:${tenantCtx.workspaceId}:${ev.id}:${Date.now()}:${createHash("sha256").update(signedUrl).digest("hex").slice(0, 8)}`,
        metadata: {
          returnInspectionId: ev.returnInspectionId,
          expiresInSeconds,
        },
      })
    );

    return {
      qcEvidenceId: ev.id,
      signedUrl,
      expiresInSeconds,
      mimeType: ev.mimeType,
      fileSizeBytes: ev.fileSizeBytes,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

export interface ListQcQueueOptions {
  search?: string;
  disposition?: QcDisposition;
  status?: "ACTIVE" | "REVERSED";
  page?: number;
  pageSize?: number;
}

export async function listQcQueueAndInspections(
  ctx: TenantContext,
  options: ListQcQueueOptions = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(Math.max(1, options.pageSize ?? 20), 100);
  const trimmedSearch = options.search?.trim();

  const candidateReturnItems = await prisma.returnItem.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      receivedQty: { gt: 0 },
      returnRequest: {
        status: { in: ["RECEIVED", "QC_IN_PROGRESS", "QC_COMPLETED"] },
      },
      ...(trimmedSearch
        ? {
            OR: [
              { returnRequest: { returnNumber: { contains: trimmedSearch, mode: "insensitive" } } },
              { orderItem: { externalSku: { contains: trimmedSearch, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    include: {
      returnRequest: {
        select: {
          id: true,
          returnNumber: true,
          returnType: true,
          status: true,
          order: { select: { id: true, externalOrderId: true, channel: true } },
        },
      },
      orderItem: {
        select: {
          id: true,
          externalSku: true,
          title: true,
          productVariantId: true,
        },
      },
    },
    orderBy: [{ updatedAt: "desc" }],
    take: 100,
  });

  const awaitingQc = candidateReturnItems.filter(
    (ri) =>
      ri.receivedQty - (ri.restockedQty + ri.damagedQty + ri.rejectedQty + ri.scrappedQty) > 0
  );

  const inspWhere: Prisma.ReturnInspectionWhereInput = {
    workspaceId: tenantCtx.workspaceId,
    ...(options.disposition ? { disposition: options.disposition } : {}),
    ...(options.status ? { status: options.status } : {}),
    ...(trimmedSearch
      ? {
          OR: [
            { id: { contains: trimmedSearch, mode: "insensitive" } },
            {
              returnItem: {
                returnRequest: { returnNumber: { contains: trimmedSearch, mode: "insensitive" } },
              },
            },
            { productVariant: { internalSku: { contains: trimmedSearch, mode: "insensitive" } } },
          ],
        }
      : {}),
  };

  const [totalInspections, inspections] = await Promise.all([
    prisma.returnInspection.count({ where: inspWhere }),
    prisma.returnInspection.findMany({
      where: inspWhere,
      include: {
        returnItem: {
          include: {
            returnRequest: {
              select: { id: true, returnNumber: true, returnType: true, orderId: true },
            },
            orderItem: { select: { id: true, externalSku: true, title: true } },
          },
        },
        productVariant: { select: { id: true, internalSku: true, title: true } },
        qcEvidence: { select: { id: true } },
      },
      orderBy: [{ inspectedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return { awaitingQc, inspections, totalInspections, page, pageSize };
}

export async function getReturnInspectionDetail(
  ctx: TenantContext,
  inspectionId: string
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const row = await prisma.returnInspection.findUnique({
    where: {
      workspaceId_id: {
        workspaceId: tenantCtx.workspaceId,
        id: inspectionId,
      },
    },
    include: {
      returnItem: {
        include: {
          returnRequest: {
            include: {
              order: { select: { id: true, externalOrderId: true, channel: true } },
            },
          },
          orderItem: true,
        },
      },
      warehouse: { select: { id: true, code: true, name: true } },
      productVariant: { select: { id: true, internalSku: true, title: true } },
      movements: {
        orderBy: { createdAt: "asc" },
        include: { inventoryMovement: true },
      },
      dispatchAllocations: {
        orderBy: { allocationSeq: "asc" },
      },
      qcEvidence: {
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!row) {
    throw new DomainNotFoundError(
      "ReturnInspection not found in workspace",
      "RETURN_INSPECTION_NOT_FOUND"
    );
  }
  return row;
}
