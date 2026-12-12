import { randomUUID } from "node:crypto";
import type {
  AuditLog,
  Order,
  OrderItem,
  Prisma,
  ReturnItem,
  ReturnRequest,
  ReturnRequestStatus,
  ReturnShipment,
  ReturnShipmentItem,
  ReturnShipmentStatus,
  Shipment,
  ShipmentDispatchItem,
  ShipmentItem,
} from "@prisma/client";
import {
  PHASE_3_2_AUDIT_ACTIONS,
  PHASE_3_5_AUDIT_ACTIONS,
  closeShortReceiptInputSchema,
  createReturnFromRtoInputSchema,
  createReturnRequestInputSchema,
  recordReturnReceiptInputSchema,
  upsertReturnShipmentInputSchema,
  type CloseShortReceiptInput,
  type CreateReturnFromRtoInput,
  type CreateReturnRequestInput,
  type RecordReturnReceiptInput,
  type UpsertReturnShipmentInput,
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
  recordServiceAuditEvent,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";

export interface ReturnRequestWithDetails extends ReturnRequest {
  items: ReturnItem[];
  shipments: Array<ReturnShipment & { items: ReturnShipmentItem[] }>;
}

export interface ReturnMutationResult {
  idempotent: boolean;
  returnRequest: ReturnRequestWithDetails;
}

export interface ReturnShipmentMutationResult {
  idempotent: boolean;
  returnShipment: ReturnShipment & { items: ReturnShipmentItem[] };
  returnRequest: ReturnRequestWithDetails;
}

const VALID_RETURN_SHIPMENT_TRANSITIONS: Record<
  ReturnShipmentStatus,
  readonly ReturnShipmentStatus[]
> = {
  PENDING: ["PENDING", "IN_TRANSIT", "DELIVERED", "CANCELLED"],
  IN_TRANSIT: ["IN_TRANSIT", "DELIVERED", "LOST"],
  DELIVERED: ["DELIVERED"],
  LOST: ["LOST"],
  CANCELLED: ["CANCELLED"],
};

function sortStringsAsc(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function generateReturnNumber(prefix: string): string {
  const token = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  return `${prefix}-${token}`;
}

async function fetchHydratedReturnRequestOutsideTx(
  workspaceId: string,
  returnRequestId: string
): Promise<ReturnRequestWithDetails | null> {
  return prisma.returnRequest.findUnique({
    where: {
      workspaceId_id: {
        workspaceId,
        id: returnRequestId,
      },
    },
    include: {
      items: { orderBy: { id: "asc" } },
      shipments: {
        orderBy: { id: "asc" },
        include: {
          items: { orderBy: { id: "asc" } },
        },
      },
    },
  });
}

async function lockOrderAndItemsInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderId: string,
  orderItemIds: readonly string[]
): Promise<{ order: Order; itemsById: Map<string, OrderItem> }> {
  const orders = await tx.$queryRaw<Order[]>`
    SELECT *
    FROM "Order"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ${orderId}
    FOR UPDATE
  `;
  const order = orders[0];
  if (!order) {
    throw new DomainNotFoundError("Order not found in workspace", "ORDER_NOT_FOUND");
  }

  const sortedItemIds = sortStringsAsc(orderItemIds);
  const items =
    sortedItemIds.length === 0
      ? []
      : await tx.$queryRaw<OrderItem[]>`
          SELECT *
          FROM "OrderItem"
          WHERE "workspaceId" = ${workspaceId}
            AND "orderId" = ${orderId}
            AND "id" = ANY(${sortedItemIds}::text[])
          ORDER BY "id" ASC
          FOR UPDATE
        `;
  if (items.length !== sortedItemIds.length) {
    throw new DomainNotFoundError(
      "One or more OrderItem records were not found on the order in this workspace",
      "ORDER_ITEM_NOT_FOUND"
    );
  }
  return {
    order,
    itemsById: new Map(items.map((item) => [item.id, item])),
  };
}

async function lockShipmentsAndItemsForOrderItemsInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderItemIds: readonly string[]
): Promise<{ shipments: Shipment[]; shipmentItems: ShipmentItem[] }> {
  const sortedItemIds = sortStringsAsc(orderItemIds);
  if (sortedItemIds.length === 0) {
    return { shipments: [], shipmentItems: [] };
  }

  const shipmentRefs = await tx.$queryRaw<Array<{ shipmentId: string }>>`
    SELECT DISTINCT "shipmentId"
    FROM "ShipmentItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "orderItemId" = ANY(${sortedItemIds}::text[])
    ORDER BY "shipmentId" ASC
  `;
  const shipmentIds = shipmentRefs.map((r) => r.shipmentId);
  if (shipmentIds.length === 0) {
    return { shipments: [], shipmentItems: [] };
  }

  const shipments = await tx.$queryRaw<Shipment[]>`
    SELECT *
    FROM "Shipment"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ANY(${shipmentIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const shipmentItems = await tx.$queryRaw<ShipmentItem[]>`
    SELECT *
    FROM "ShipmentItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "shipmentId" = ANY(${shipmentIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  return { shipments, shipmentItems };
}

async function lockExistingReturnsForOrderItemsInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderItemIds: readonly string[]
): Promise<{ returnRequestsById: Map<string, ReturnRequest>; returnItems: ReturnItem[] }> {
  const sortedItemIds = sortStringsAsc(orderItemIds);
  if (sortedItemIds.length === 0) {
    return { returnRequestsById: new Map(), returnItems: [] };
  }

  const reqRefs = await tx.$queryRaw<Array<{ returnRequestId: string }>>`
    SELECT DISTINCT "returnRequestId"
    FROM "ReturnItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "orderItemId" = ANY(${sortedItemIds}::text[])
    ORDER BY "returnRequestId" ASC
  `;
  const reqIds = reqRefs.map((r) => r.returnRequestId);
  if (reqIds.length === 0) {
    return { returnRequestsById: new Map(), returnItems: [] };
  }

  const returnRequests = await tx.$queryRaw<ReturnRequest[]>`
    SELECT *
    FROM "ReturnRequest"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ANY(${reqIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const returnItems = await tx.$queryRaw<ReturnItem[]>`
    SELECT *
    FROM "ReturnItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "returnRequestId" = ANY(${reqIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  return {
    returnRequestsById: new Map(returnRequests.map((r) => [r.id, r])),
    returnItems,
  };
}

async function lockReturnRequestGraphInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  returnRequestId: string
): Promise<{
  returnRequest: ReturnRequest;
  returnItems: ReturnItem[];
  returnShipments: ReturnShipment[];
  returnShipmentItems: ReturnShipmentItem[];
}> {
  const reqRows = await tx.$queryRaw<ReturnRequest[]>`
    SELECT *
    FROM "ReturnRequest"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ${returnRequestId}
    FOR UPDATE
  `;
  const returnRequest = reqRows[0];
  if (!returnRequest) {
    throw new DomainNotFoundError("ReturnRequest not found in workspace", "RETURN_REQUEST_NOT_FOUND");
  }

  const returnItems = await tx.$queryRaw<ReturnItem[]>`
    SELECT *
    FROM "ReturnItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "returnRequestId" = ${returnRequestId}
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const returnShipments = await tx.$queryRaw<ReturnShipment[]>`
    SELECT *
    FROM "ReturnShipment"
    WHERE "workspaceId" = ${workspaceId}
      AND "returnRequestId" = ${returnRequestId}
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const shipmentIds = returnShipments.map((s) => s.id);
  const returnShipmentItems =
    shipmentIds.length === 0
      ? []
      : await tx.$queryRaw<ReturnShipmentItem[]>`
          SELECT *
          FROM "ReturnShipmentItem"
          WHERE "workspaceId" = ${workspaceId}
            AND "returnShipmentId" = ANY(${shipmentIds}::text[])
          ORDER BY "id" ASC
          FOR UPDATE
        `;

  return {
    returnRequest,
    returnItems,
    returnShipments,
    returnShipmentItems,
  };
}

function assertCirReplayEquivalent(
  existing: ReturnRequestWithDetails,
  workspaceId: string,
  dto: CreateReturnRequestInput
): void {
  if (
    existing.workspaceId !== workspaceId ||
    existing.orderId !== dto.orderId ||
    existing.returnType !== "CUSTOMER_RETURN"
  ) {
    throw new IdempotencyConflictError(
      "AUDIT_LOG",
      "ReturnRequest idempotencyKey already exists for a different order or returnType"
    );
  }
  const existingMap = new Map(existing.items.map((i) => [i.orderItemId, i.expectedQty]));
  if (existingMap.size !== dto.items.length) {
    throw new IdempotencyConflictError(
      "AUDIT_LOG",
      "ReturnRequest idempotencyKey item count mismatch"
    );
  }
  for (const item of dto.items) {
    if (existingMap.get(item.orderItemId) !== item.expectedQty) {
      throw new IdempotencyConflictError(
        "AUDIT_LOG",
        "ReturnRequest idempotencyKey item quantity mismatch"
      );
    }
  }
}

/**
 * Batch 2 Operation 1: Seller-entered Customer-Initiated Return (CIR) intake.
 * Acquires locks in global §8.1 order:
 * `Order -> OrderItem (ASC) -> Shipment (ASC) -> ShipmentItem (ASC) -> ReturnRequest (ASC) -> ReturnItem (ASC) -> AuditLog`.
 */
export async function createReturnRequest(
  ctx: TenantContext,
  input: CreateReturnRequestInput
): Promise<ReturnMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createReturnRequestInputSchema, input);

  const seenOrderItemIds = new Set<string>();
  for (const item of dto.items) {
    if (seenOrderItemIds.has(item.orderItemId)) {
      throw new DomainValidationError(
        `Duplicate orderItemId ${item.orderItemId} in createReturnRequest items`
      );
    }
    seenOrderItemIds.add(item.orderItemId);
  }

  try {
    const existingOutside = await prisma.returnRequest.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
      include: {
        items: { orderBy: { id: "asc" } },
        shipments: {
          orderBy: { id: "asc" },
          include: { items: { orderBy: { id: "asc" } } },
        },
      },
    });
    if (existingOutside) {
      assertCirReplayEquivalent(existingOutside, tenantCtx.workspaceId, dto);
      return { idempotent: true, returnRequest: existingOutside };
    }

    let inTxIdempotent = false;
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;
        const requestedOrderItemIds = dto.items.map((i) => i.orderItemId);

        // 1. Order -> OrderItem (ASC)
        const { order } = await lockOrderAndItemsInTx(
          tx,
          tenantCtx.workspaceId,
          dto.orderId,
          requestedOrderItemIds
        );

        // 2. Shipment (ASC) -> ShipmentItem (ASC)
        const { shipmentItems } = await lockShipmentsAndItemsForOrderItemsInTx(
          tx,
          tenantCtx.workspaceId,
          requestedOrderItemIds
        );

        // 3. ReturnRequest (ASC) -> ReturnItem (ASC)
        const { returnRequestsById, returnItems } = await lockExistingReturnsForOrderItemsInTx(
          tx,
          tenantCtx.workspaceId,
          requestedOrderItemIds
        );

        // Re-check idempotencyKey under locks
        const existingInTx = await tx.returnRequest.findUnique({
          where: { idempotencyKey: dto.idempotencyKey },
          include: {
            items: { orderBy: { id: "asc" } },
            shipments: {
              orderBy: { id: "asc" },
              include: { items: { orderBy: { id: "asc" } } },
            },
          },
        });
        if (existingInTx) {
          assertCirReplayEquivalent(existingInTx, tenantCtx.workspaceId, dto);
          inTxIdempotent = true;
          return existingInTx;
        }

        const effectiveAccountId =
          dto.marketplaceAccountId !== undefined
            ? dto.marketplaceAccountId
            : order.marketplaceAccountId;
        if (
          dto.marketplaceAccountId &&
          dto.marketplaceAccountId !== order.marketplaceAccountId
        ) {
          throw new DomainConflictError(
            "marketplaceAccountId does not match the owning Order",
            "MARKETPLACE_ACCOUNT_MISMATCH"
          );
        }

        // Disjoint CIR eligibility: SUM(ShipmentItem.deliveredQty) - activeCirQty
        const deliveredByOrderItem = new Map<string, number>();
        for (const si of shipmentItems) {
          deliveredByOrderItem.set(
            si.orderItemId,
            (deliveredByOrderItem.get(si.orderItemId) ?? 0) + si.deliveredQty
          );
        }

        const activeCirByOrderItem = new Map<string, number>();
        for (const ri of returnItems) {
          const parentReq = returnRequestsById.get(ri.returnRequestId);
          if (
            parentReq &&
            parentReq.returnType === "CUSTOMER_RETURN" &&
            parentReq.status !== "CANCELLED" &&
            parentReq.status !== "REJECTED"
          ) {
            activeCirByOrderItem.set(
              ri.orderItemId,
              (activeCirByOrderItem.get(ri.orderItemId) ?? 0) + ri.expectedQty
            );
          }
        }

        for (const reqItem of dto.items) {
          const delivered = deliveredByOrderItem.get(reqItem.orderItemId) ?? 0;
          const activeCir = activeCirByOrderItem.get(reqItem.orderItemId) ?? 0;
          const cirEligible = delivered - activeCir;
          if (reqItem.expectedQty > cirEligible) {
            throw new DomainConflictError(
              `Requested CIR quantity (${reqItem.expectedQty}) exceeds eligible delivered quantity (${cirEligible}) for OrderItem ${reqItem.orderItemId}`,
              "CIR_ELIGIBILITY_EXCEEDED"
            );
          }
        }

        const now = new Date();
        const status: ReturnRequestStatus = dto.autoApprove ? "APPROVED" : "REQUESTED";
        const returnNumber = dto.returnNumber ?? generateReturnNumber("RET");

        const createdReq = await tx.returnRequest.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            orderId: order.id,
            marketplaceAccountId: effectiveAccountId ?? null,
            returnNumber,
            returnType: "CUSTOMER_RETURN",
            status,
            externalReturnId: dto.externalReturnId ?? null,
            reasonCode: dto.reasonCode ?? null,
            reasonNotes: dto.reasonNotes ?? null,
            idempotencyKey: dto.idempotencyKey,
            approvedAt: dto.autoApprove ? now : null,
            createdById: tenantCtx.actorId,
          },
        });

        const createdItems: ReturnItem[] = [];
        for (const i of dto.items) {
          const ri = await tx.returnItem.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              returnRequestId: createdReq.id,
              orderItemId: i.orderItemId,
              expectedQty: i.expectedQty,
              reasonNotes: i.reasonNotes ?? null,
            },
          });
          createdItems.push(ri);
        }

        const created: ReturnRequestWithDetails = {
          ...createdReq,
          items: createdItems.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
          shipments: [],
        };

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_5_AUDIT_ACTIONS.RETURN_REQUEST_CREATED,
          resource: "ReturnRequest",
          resourceId: created.id,
          idempotencyKey: `ret:create:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            orderId: order.id,
            returnNumber: created.returnNumber,
            returnType: "CUSTOMER_RETURN",
            status: created.status,
            items: dto.items.map((i) => ({
              orderItemId: i.orderItemId,
              expectedQty: i.expectedQty,
            })),
          },
        });

        return created;
      })
    );

    return {
      idempotent: inTxIdempotent,
      returnRequest: result,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 2 Operation 2: Explicit RTO-to-ReturnRequest linkage (`createReturnFromRto`).
 * Leaves `recordRtoReceived` completely unchanged.
 * Lock order (§8.2):
 * `Order -> OrderItem -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> AuditLog`.
 */
export async function createReturnFromRto(
  ctx: TenantContext,
  input: CreateReturnFromRtoInput
): Promise<ReturnMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createReturnFromRtoInputSchema, input);

  try {
    // Outside-tx idempotent replay check
    const existingByKey = await prisma.returnRequest.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
      include: {
        items: { orderBy: { id: "asc" } },
        shipments: {
          orderBy: { id: "asc" },
          include: { items: { orderBy: { id: "asc" } } },
        },
      },
    });
    if (existingByKey) {
      if (
        existingByKey.workspaceId !== tenantCtx.workspaceId ||
        existingByKey.returnType !== "RTO" ||
        !existingByKey.items.some(
          (i) => i.sourceDeliveryAuditLogId === dto.sourceDeliveryAuditLogId
        )
      ) {
        throw new IdempotencyConflictError(
          "AUDIT_LOG",
          "ReturnRequest idempotencyKey belongs to a different workspace or RTO source event"
        );
      }
      return { idempotent: true, returnRequest: existingByKey };
    }

    // Resolve orderId & orderItemId read-only outside locks so we can acquire Order -> OrderItem first
    const preShipmentItem = await prisma.shipmentItem.findUnique({
      where: {
        workspaceId_id: {
          workspaceId: tenantCtx.workspaceId,
          id: dto.shipmentItemId,
        },
      },
      include: {
        shipment: {
          select: { id: true, workspaceId: true, orderId: true },
        },
      },
    });
    if (
      !preShipmentItem ||
      preShipmentItem.shipmentId !== dto.shipmentId ||
      preShipmentItem.shipment.workspaceId !== tenantCtx.workspaceId
    ) {
      throw new DomainNotFoundError(
        "ShipmentItem was not found on the specified shipment in this workspace",
        "SHIPMENT_ITEM_NOT_FOUND"
      );
    }

    const preOrderId = preShipmentItem.shipment.orderId;
    const preOrderItemId = preShipmentItem.orderItemId;
    let inTxIdempotent = false;

    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;

        // 1. Order -> OrderItem (ASC)
        const { order } = await lockOrderAndItemsInTx(
          tx,
          tenantCtx.workspaceId,
          preOrderId,
          [preOrderItemId]
        );

        // 2. Shipment (ASC) -> ShipmentItem (ASC)
        const { shipments, shipmentItems } = await lockShipmentsAndItemsForOrderItemsInTx(
          tx,
          tenantCtx.workspaceId,
          [preOrderItemId]
        );
        const lockedShipment = shipments.find((s) => s.id === dto.shipmentId);
        const lockedSi = shipmentItems.find((si) => si.id === dto.shipmentItemId);
        if (
          !lockedShipment ||
          !lockedSi ||
          lockedShipment.orderId !== order.id ||
          lockedSi.orderItemId !== preOrderItemId
        ) {
          throw new DomainConflictError(
            "Shipment/ShipmentItem ownership changed concurrently; please retry",
            "SHIPMENT_LINEAGE_CHANGED"
          );
        }

        // 3. ShipmentDispatchItem (ASC)
        const lockedDispatches = await tx.$queryRaw<ShipmentDispatchItem[]>`
          SELECT *
          FROM "ShipmentDispatchItem"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "shipmentItemId" = ${lockedSi.id}
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        // 4. ReturnRequest (ASC) -> ReturnItem (ASC)
        const { returnRequestsById, returnItems } = await lockExistingReturnsForOrderItemsInTx(
          tx,
          tenantCtx.workspaceId,
          [preOrderItemId]
        );

        // Re-check idempotencyKey under locks
        const existingInTx = await tx.returnRequest.findUnique({
          where: { idempotencyKey: dto.idempotencyKey },
          include: {
            items: { orderBy: { id: "asc" } },
            shipments: {
              orderBy: { id: "asc" },
              include: { items: { orderBy: { id: "asc" } } },
            },
          },
        });
        if (existingInTx) {
          if (
            existingInTx.workspaceId !== tenantCtx.workspaceId ||
            existingInTx.returnType !== "RTO" ||
            !existingInTx.items.some(
              (i) => i.sourceDeliveryAuditLogId === dto.sourceDeliveryAuditLogId
            )
          ) {
            throw new IdempotencyConflictError(
              "AUDIT_LOG",
              "ReturnRequest idempotencyKey belongs to a different workspace or RTO source event"
            );
          }
          inTxIdempotent = true;
          return existingInTx;
        }

        // 5. Lock AuditLog (`RTO_RECEIVED`)
        const auditRows = await tx.$queryRaw<AuditLog[]>`
          SELECT *
          FROM "AuditLog"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.sourceDeliveryAuditLogId}
          FOR UPDATE
        `;
        const rtoAudit = auditRows[0];
        if (!rtoAudit) {
          throw new DomainNotFoundError(
            "Source RTO_RECEIVED audit log not found in workspace",
            "RTO_AUDIT_LOG_NOT_FOUND"
          );
        }
        if (
          rtoAudit.action !== PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED ||
          rtoAudit.resource !== "ShipmentDispatchItem" ||
          !rtoAudit.resourceId
        ) {
          throw new DomainConflictError(
            "sourceDeliveryAuditLogId must reference an RTO_RECEIVED event on a ShipmentDispatchItem",
            "INVALID_RTO_AUDIT_LOG"
          );
        }

        const linkedDispatch = lockedDispatches.find(
          (d) => d.id === rtoAudit.resourceId && d.entryType === "DISPATCH"
        );
        if (!linkedDispatch) {
          throw new DomainConflictError(
            "RTO_RECEIVED audit log does not belong to the specified ShipmentItem",
            "RTO_AUDIT_SHIPMENT_MISMATCH"
          );
        }

        const meta = (rtoAudit.metadata ?? {}) as Record<string, unknown>;
        const eventQty = typeof meta.qty === "number" ? meta.qty : Number(meta.qty);
        if (!Number.isSafeInteger(eventQty) || eventQty <= 0) {
          throw new DomainConflictError(
            "RTO_RECEIVED audit log does not contain a valid positive qty",
            "INVALID_RTO_AUDIT_LOG"
          );
        }

        // Prevent duplicate conversion of the same RTO_RECEIVED event
        if (returnItems.some((ri) => ri.sourceDeliveryAuditLogId === rtoAudit.id)) {
          throw new DomainConflictError(
            "This RTO_RECEIVED event has already been converted to a ReturnItem",
            "RTO_EVENT_ALREADY_CONVERTED"
          );
        }

        // Disjoint RTO eligibility: SUM(ShipmentItem.rtoReceivedQty) - activeRtoQty
        const totalRtoReceived = shipmentItems.reduce((sum, si) => sum + si.rtoReceivedQty, 0);
        const activeRtoQty = returnItems.reduce((sum, ri) => {
          const req = returnRequestsById.get(ri.returnRequestId);
          if (
            req &&
            req.returnType === "RTO" &&
            req.status !== "CANCELLED" &&
            req.status !== "REJECTED"
          ) {
            return sum + ri.expectedQty;
          }
          return sum;
        }, 0);

        const rtoEligible = totalRtoReceived - activeRtoQty;
        if (eventQty > rtoEligible) {
          throw new DomainConflictError(
            `RTO event quantity (${eventQty}) exceeds remaining RTO eligible quantity (${rtoEligible})`,
            "RTO_ELIGIBILITY_EXCEEDED"
          );
        }

        const now = new Date();
        const returnNumber = dto.returnNumber ?? generateReturnNumber("RTO");

        const createdReq = await tx.returnRequest.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            orderId: order.id,
            marketplaceAccountId: order.marketplaceAccountId,
            returnNumber,
            returnType: "RTO",
            status: "APPROVED",
            reasonCode: "CARRIER_RTO",
            reasonNotes: dto.reasonNotes ?? null,
            idempotencyKey: dto.idempotencyKey,
            approvedAt: now,
            createdById: tenantCtx.actorId,
          },
        });

        const createdItem = await tx.returnItem.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            returnRequestId: createdReq.id,
            orderItemId: lockedSi.orderItemId,
            sourceDeliveryAuditLogId: rtoAudit.id,
            expectedQty: eventQty,
          },
        });

        const created: ReturnRequestWithDetails = {
          ...createdReq,
          items: [createdItem],
          shipments: [],
        };

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_5_AUDIT_ACTIONS.RETURN_CREATED_FROM_RTO,
          resource: "ReturnRequest",
          resourceId: created.id,
          idempotencyKey: `ret:rto:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            orderId: order.id,
            shipmentId: lockedShipment.id,
            shipmentItemId: lockedSi.id,
            sourceDeliveryAuditLogId: rtoAudit.id,
            expectedQty: eventQty,
          },
        });

        return created;
      })
    );

    return {
      idempotent: inTxIdempotent,
      returnRequest: result,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 2 Operation 3: Create or update `ReturnShipment` and `ReturnShipmentItem` allocations.
 * Supports `DIRECT_HANDOFF` walk-ins and multiple parcels/items per return.
 * Carrier `DELIVERED` never mutates `receivedQty`.
 */
export async function upsertReturnShipment(
  ctx: TenantContext,
  input: UpsertReturnShipmentInput
): Promise<ReturnShipmentMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(upsertReturnShipmentInputSchema, input);

  const auditIdempotencyKey = `ret:ship:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expectedMeta = {
    returnRequestId: dto.returnRequestId,
    returnShipmentId: dto.returnShipmentId ?? null,
    carrierName: dto.carrierName,
    awbNumber: dto.awbNumber ?? null,
    status: dto.status ?? null,
    items: (dto.items ?? []).map((i) => ({
      returnItemId: i.returnItemId,
      expectedQty: i.expectedQty,
      shippedQty: i.shippedQty ?? null,
    })),
  };

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.RETURN_SHIPMENT_UPSERTED,
    resource: "ReturnRequest",
    resourceId: dto.returnRequestId,
    idempotencyKey: auditIdempotencyKey,
    metadata: expectedMeta,
  };

  try {
    let inTxIdempotent = false;
    let capturedShipmentId: string | null = null;

    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;

            // Lock ReturnRequest -> ReturnItem (ASC) -> ReturnShipment (ASC) -> ReturnShipmentItem (ASC)
            const graph = await lockReturnRequestGraphInTx(
              tx,
              tenantCtx.workspaceId,
              dto.returnRequestId
            );

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "upsertReturnShipment idempotencyKey payload mismatch"
                );
              }
              inTxIdempotent = true;
              const auditPayload = (existingAudit.metadata ?? {}) as Record<string, unknown>;
              capturedShipmentId =
                typeof auditPayload.createdOrUpdatedShipmentId === "string"
                  ? auditPayload.createdOrUpdatedShipmentId
                  : dto.returnShipmentId ?? null;
              return existingAudit;
            }

            const { returnRequest, returnItems, returnShipments, returnShipmentItems } = graph;

            if (
              returnRequest.status === "REQUESTED" ||
              returnRequest.status === "REJECTED" ||
              returnRequest.status === "CANCELLED" ||
              returnRequest.status === "CLOSED" ||
              returnRequest.status === "CLOSED_UNRECEIVED"
            ) {
              throw new DomainConflictError(
                `Cannot upsert ReturnShipment while ReturnRequest is in status ${returnRequest.status}`,
                "INVALID_RETURN_REQUEST_STATE"
              );
            }

            const isDirectHandoff = dto.carrierName.toUpperCase() === "DIRECT_HANDOFF";
            const existingShipment = dto.returnShipmentId
              ? returnShipments.find((s) => s.id === dto.returnShipmentId)
              : undefined;
            if (dto.returnShipmentId && !existingShipment) {
              throw new DomainNotFoundError(
                "ReturnShipment not found on this ReturnRequest in workspace",
                "RETURN_SHIPMENT_NOT_FOUND"
              );
            }

            const targetStatus: ReturnShipmentStatus = existingShipment
              ? (dto.status as ReturnShipmentStatus | undefined) ?? existingShipment.status
              : (dto.status as ReturnShipmentStatus | undefined) ??
                (isDirectHandoff ? "DELIVERED" : "PENDING");

            if (existingShipment) {
              const allowedNext = VALID_RETURN_SHIPMENT_TRANSITIONS[existingShipment.status];
              if (!allowedNext.includes(targetStatus)) {
                throw new DomainConflictError(
                  `Invalid ReturnShipment status transition ${existingShipment.status} -> ${targetStatus}`,
                  "INVALID_RETURN_SHIPMENT_TRANSITION"
                );
              }
            } else if (targetStatus === "LOST") {
              throw new DomainConflictError(
                "Cannot create a new ReturnShipment directly in LOST status",
                "INVALID_RETURN_SHIPMENT_TRANSITION"
              );
            }

            // Enforce workspace-scoped tracking uniqueness across active parcels
            if (dto.awbNumber && targetStatus !== "CANCELLED") {
              const dupAwb = await tx.returnShipment.findFirst({
                where: {
                  workspaceId: tenantCtx.workspaceId,
                  carrierName: dto.carrierName,
                  awbNumber: dto.awbNumber,
                  status: { not: "CANCELLED" },
                  ...(existingShipment ? { id: { not: existingShipment.id } } : {}),
                },
                select: { id: true },
              });
              if (dupAwb) {
                throw new DomainConflictError(
                  `Duplicate tracking number ${dto.awbNumber} for carrier ${dto.carrierName}`,
                  "DUPLICATE_RETURN_TRACKING_NUMBER"
                );
              }
            }

            const returnItemsById = new Map(returnItems.map((ri) => [ri.id, ri]));
            const now = new Date();
            let shipmentRecord: ReturnShipment;

            if (!existingShipment) {
              if (!dto.items || dto.items.length === 0) {
                throw new DomainValidationError(
                  "items are required when creating a new ReturnShipment"
                );
              }

              // Validate no duplicate returnItemId in items
              const seenReturnItemIds = new Set<string>();
              for (const line of dto.items) {
                if (seenReturnItemIds.has(line.returnItemId)) {
                  throw new DomainValidationError(
                    `Duplicate returnItemId ${line.returnItemId} in parcel items`
                  );
                }
                seenReturnItemIds.add(line.returnItemId);

                const ri = returnItemsById.get(line.returnItemId);
                if (!ri) {
                  throw new DomainNotFoundError(
                    `ReturnItem ${line.returnItemId} not found on ReturnRequest`,
                    "RETURN_ITEM_NOT_FOUND"
                  );
                }

                const shippedQty =
                  line.shippedQty ?? (isDirectHandoff ? line.expectedQty : 0);
                if (shippedQty < 0 || shippedQty > line.expectedQty) {
                  throw new DomainConflictError(
                    `shippedQty (${shippedQty}) must be within 0..expectedQty (${line.expectedQty})`,
                    "RETURN_SHIPMENT_ALLOCATION_EXCEEDED"
                  );
                }

                const otherAllocated = returnShipmentItems
                  .filter((rsi) => {
                    if (rsi.returnItemId !== ri.id) return false;
                    const parentShip = returnShipments.find(
                      (s) => s.id === rsi.returnShipmentId
                    );
                    return parentShip && parentShip.status !== "CANCELLED";
                  })
                  .reduce((sum, rsi) => sum + rsi.expectedQty, 0);

                const maxAllocatable = ri.expectedQty - ri.cancelledUnshippedQty;
                if (otherAllocated + line.expectedQty > maxAllocatable) {
                  throw new DomainConflictError(
                    `Allocated parcel quantity (${otherAllocated + line.expectedQty}) exceeds ReturnItem eligible quantity (${maxAllocatable})`,
                    "RETURN_SHIPMENT_ALLOCATION_EXCEEDED"
                  );
                }
              }

              shipmentRecord = await tx.returnShipment.create({
                data: {
                  workspaceId: tenantCtx.workspaceId,
                  returnRequestId: returnRequest.id,
                  carrierName: dto.carrierName,
                  awbNumber: dto.awbNumber ?? null,
                  trackingUrl: dto.trackingUrl ?? null,
                  status: targetStatus,
                  dispatchedAt:
                    targetStatus === "IN_TRANSIT" || targetStatus === "DELIVERED" ? now : null,
                  deliveredAt: targetStatus === "DELIVERED" ? now : null,
                  cancelledAt: targetStatus === "CANCELLED" ? now : null,
                  notes: dto.notes ?? null,
                },
              });

              for (const line of dto.items) {
                await tx.returnShipmentItem.create({
                  data: {
                    workspaceId: tenantCtx.workspaceId,
                    returnShipmentId: shipmentRecord.id,
                    returnItemId: line.returnItemId,
                    expectedQty: line.expectedQty,
                    shippedQty: line.shippedQty ?? (isDirectHandoff ? line.expectedQty : 0),
                  },
                });
              }
            } else {
              // Update existing shipment
              if (dto.items && dto.items.length > 0) {
                const existingLinesByReturnItem = new Map(
                  returnShipmentItems
                    .filter((rsi) => rsi.returnShipmentId === existingShipment.id)
                    .map((rsi) => [rsi.returnItemId, rsi])
                );

                for (const line of dto.items) {
                  const ri = returnItemsById.get(line.returnItemId);
                  if (!ri) {
                    throw new DomainNotFoundError(
                      `ReturnItem ${line.returnItemId} not found on ReturnRequest`,
                      "RETURN_ITEM_NOT_FOUND"
                    );
                  }
                  const existingRsi = existingLinesByReturnItem.get(line.returnItemId);
                  const nextShipped =
                    line.shippedQty ?? existingRsi?.shippedQty ?? line.expectedQty;
                  if (nextShipped < 0 || nextShipped > line.expectedQty) {
                    throw new DomainConflictError(
                      `shippedQty (${nextShipped}) must be within 0..expectedQty (${line.expectedQty})`,
                      "RETURN_SHIPMENT_ALLOCATION_EXCEEDED"
                    );
                  }
                  if (existingRsi) {
                    if (
                      nextShipped < existingRsi.receivedQty + existingRsi.shortReceivedQty
                    ) {
                      throw new DomainConflictError(
                        "Cannot reduce shippedQty below already received + shortReceived quantity",
                        "RETURN_SHIPMENT_ALLOCATION_EXCEEDED"
                      );
                    }
                  }

                  const otherAllocated = returnShipmentItems
                    .filter((rsi) => {
                      if (rsi.returnItemId !== ri.id) return false;
                      if (rsi.returnShipmentId === existingShipment.id) return false;
                      const parentShip = returnShipments.find(
                        (s) => s.id === rsi.returnShipmentId
                      );
                      return parentShip && parentShip.status !== "CANCELLED";
                    })
                    .reduce((sum, rsi) => sum + rsi.expectedQty, 0);

                  const maxAllocatable = ri.expectedQty - ri.cancelledUnshippedQty;
                  if (targetStatus !== "CANCELLED" && otherAllocated + line.expectedQty > maxAllocatable) {
                    throw new DomainConflictError(
                      `Allocated parcel quantity (${otherAllocated + line.expectedQty}) exceeds ReturnItem eligible quantity (${maxAllocatable})`,
                      "RETURN_SHIPMENT_ALLOCATION_EXCEEDED"
                    );
                  }

                  if (existingRsi) {
                    await tx.returnShipmentItem.update({
                      where: {
                        workspaceId_id: {
                          workspaceId: tenantCtx.workspaceId,
                          id: existingRsi.id,
                        },
                      },
                      data: {
                        expectedQty: line.expectedQty,
                        shippedQty: nextShipped,
                      },
                    });
                    existingRsi.expectedQty = line.expectedQty;
                    existingRsi.shippedQty = nextShipped;
                  } else {
                    const createdRsi = await tx.returnShipmentItem.create({
                      data: {
                        workspaceId: tenantCtx.workspaceId,
                        returnShipmentId: existingShipment.id,
                        returnItemId: line.returnItemId,
                        expectedQty: line.expectedQty,
                        shippedQty: nextShipped,
                      },
                    });
                    returnShipmentItems.push(createdRsi);
                  }
                }
              }

              shipmentRecord = await tx.returnShipment.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: existingShipment.id,
                  },
                },
                data: {
                  carrierName: dto.carrierName,
                  awbNumber: dto.awbNumber !== undefined ? dto.awbNumber : existingShipment.awbNumber,
                  trackingUrl:
                    dto.trackingUrl !== undefined ? dto.trackingUrl : existingShipment.trackingUrl,
                  status: targetStatus,
                  dispatchedAt:
                    existingShipment.dispatchedAt ??
                    (targetStatus === "IN_TRANSIT" || targetStatus === "DELIVERED" ? now : null),
                  deliveredAt:
                    existingShipment.deliveredAt ?? (targetStatus === "DELIVERED" ? now : null),
                  lostAt: existingShipment.lostAt ?? (targetStatus === "LOST" ? now : null),
                  cancelledAt:
                    existingShipment.cancelledAt ?? (targetStatus === "CANCELLED" ? now : null),
                  notes: dto.notes !== undefined ? dto.notes : existingShipment.notes,
                },
              });

              // §4.3: On LOST transition, move only shippedUnreceivedQty (never unshipped) to lostInTransitQty
              if (targetStatus === "LOST" && existingShipment.status !== "LOST") {
                const linesOnLostParcel = returnShipmentItems.filter(
                  (rsi) => rsi.returnShipmentId === existingShipment.id
                );
                for (const rsi of linesOnLostParcel) {
                  const shippedUnreceived =
                    rsi.shippedQty - rsi.receivedQty - rsi.shortReceivedQty;
                  if (shippedUnreceived > 0) {
                    const ri = returnItemsById.get(rsi.returnItemId)!;
                    const nextLost = ri.lostInTransitQty + shippedUnreceived;
                    await tx.returnItem.update({
                      where: {
                        workspaceId_id: {
                          workspaceId: tenantCtx.workspaceId,
                          id: ri.id,
                        },
                      },
                      data: { lostInTransitQty: nextLost },
                    });
                    ri.lostInTransitQty = nextLost;
                  }
                }
              }
            }

            // Advance ReturnRequest status cleanly (DELIVERED never implies RECEIVED)
            if (
              targetStatus === "IN_TRANSIT" &&
              (returnRequest.status === "APPROVED" || returnRequest.status === "PICKUP_PENDING")
            ) {
              await tx.returnRequest.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: returnRequest.id,
                  },
                },
                data: { status: "IN_TRANSIT" },
              });
            } else if (
              targetStatus === "LOST" &&
              returnItems.every(
                (ri) =>
                  ri.receivedQty === 0 &&
                  ri.lostInTransitQty + ri.cancelledUnshippedQty === ri.expectedQty
              )
            ) {
              await tx.returnRequest.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: returnRequest.id,
                  },
                },
                data: { status: "CLOSED_UNRECEIVED", closedAt: now },
              });
            }

            capturedShipmentId = shipmentRecord.id;
            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.RETURN_SHIPMENT_UPSERTED,
              resource: "ReturnRequest",
              resourceId: returnRequest.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expectedMeta,
                createdOrUpdatedShipmentId: shipmentRecord.id,
              },
            });
          })
        ),
    });

    const hydratedReq = await fetchHydratedReturnRequestOutsideTx(
      tenantCtx.workspaceId,
      dto.returnRequestId
    );
    if (!hydratedReq) {
      throw new DomainNotFoundError("ReturnRequest not found in workspace", "RETURN_REQUEST_NOT_FOUND");
    }
    const resolvedShipmentId =
      capturedShipmentId ??
      (((exec.record as { metadata?: unknown }).metadata as Record<string, unknown> | null)
        ?.createdOrUpdatedShipmentId as string | undefined);
    const hydratedShipment = hydratedReq.shipments.find((s) => s.id === resolvedShipmentId);
    if (!hydratedShipment) {
      throw new DomainNotFoundError("ReturnShipment not found after upsert", "RETURN_SHIPMENT_NOT_FOUND");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      returnShipment: hydratedShipment,
      returnRequest: hydratedReq,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 2 Operation 4: Physical warehouse receipt (`recordReturnReceipt`).
 * Updates `ReturnShipmentItem.receivedQty` and `ReturnItem.receivedQty = SUM(parcel)`.
 * NEVER mutates `InventoryBalance` or `InventoryMovement`.
 */
export async function recordReturnReceipt(
  ctx: TenantContext,
  input: RecordReturnReceiptInput
): Promise<ReturnMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(recordReturnReceiptInputSchema, input);

  const seenRsiIds = new Set<string>();
  for (const line of dto.lines) {
    if (seenRsiIds.has(line.returnShipmentItemId)) {
      throw new DomainValidationError(
        `Duplicate returnShipmentItemId ${line.returnShipmentItemId} in receipt lines`
      );
    }
    seenRsiIds.add(line.returnShipmentItemId);
  }

  const auditIdempotencyKey = `ret:recv:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.RETURN_RECEIPT_RECORDED,
    resource: "ReturnRequest",
    resourceId: dto.returnRequestId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      returnRequestId: dto.returnRequestId,
      lines: dto.lines.map((l) => ({
        returnShipmentItemId: l.returnShipmentItemId,
        receivedQtyDelta: l.receivedQtyDelta,
      })),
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

            const graph = await lockReturnRequestGraphInTx(
              tx,
              tenantCtx.workspaceId,
              dto.returnRequestId
            );

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "recordReturnReceipt idempotencyKey payload mismatch"
                );
              }
              inTxIdempotent = true;
              return existingAudit;
            }

            const { returnRequest, returnItems, returnShipments, returnShipmentItems } = graph;
            if (
              returnRequest.status === "REQUESTED" ||
              returnRequest.status === "REJECTED" ||
              returnRequest.status === "CANCELLED" ||
              returnRequest.status === "CLOSED" ||
              returnRequest.status === "CLOSED_UNRECEIVED"
            ) {
              throw new DomainConflictError(
                `Cannot record physical receipt while ReturnRequest is in status ${returnRequest.status}`,
                "INVALID_RETURN_REQUEST_STATE"
              );
            }

            const shipmentsById = new Map(returnShipments.map((s) => [s.id, s]));
            const rsiById = new Map(returnShipmentItems.map((rsi) => [rsi.id, rsi]));
            const touchedReturnItemIds = new Set<string>();

            for (const line of dto.lines) {
              const rsi = rsiById.get(line.returnShipmentItemId);
              if (!rsi) {
                throw new DomainNotFoundError(
                  `ReturnShipmentItem ${line.returnShipmentItemId} not found on ReturnRequest`,
                  "RETURN_SHIPMENT_ITEM_NOT_FOUND"
                );
              }
              const parcel = shipmentsById.get(rsi.returnShipmentId);
              if (!parcel) {
                throw new DomainNotFoundError(
                  "Parent ReturnShipment not found",
                  "RETURN_SHIPMENT_NOT_FOUND"
                );
              }
              if (parcel.status === "CANCELLED" || parcel.status === "LOST") {
                throw new DomainConflictError(
                  `Cannot receive physical units from a ${parcel.status} parcel`,
                  "INVALID_RETURN_SHIPMENT_STATE"
                );
              }

              const nextReceived = rsi.receivedQty + line.receivedQtyDelta;
              const maxReceivable = rsi.shippedQty - rsi.shortReceivedQty;
              if (nextReceived > maxReceivable) {
                throw new DomainConflictError(
                  `Receipt quantity (${nextReceived}) exceeds shipped receivable quantity (${maxReceivable}) for ReturnShipmentItem ${rsi.id}`,
                  "RETURN_RECEIPT_EXCEEDS_SHIPPED"
                );
              }

              await tx.returnShipmentItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: rsi.id,
                  },
                },
                data: { receivedQty: nextReceived },
              });
              rsi.receivedQty = nextReceived;
              touchedReturnItemIds.add(rsi.returnItemId);
            }

            // Synchronize ReturnItem.receivedQty = SUM(ReturnShipmentItem.receivedQty)
            for (const ri of returnItems) {
              if (!touchedReturnItemIds.has(ri.id)) continue;
              const sumReceived = returnShipmentItems
                .filter((rsi) => rsi.returnItemId === ri.id)
                .reduce((sum, rsi) => sum + rsi.receivedQty, 0);

              if (
                sumReceived + ri.lostInTransitQty + ri.shortReceivedQty + ri.cancelledUnshippedQty >
                ri.expectedQty
              ) {
                throw new DomainConflictError(
                  `Total received quantity (${sumReceived}) exceeds ReturnItem expectedQty (${ri.expectedQty})`,
                  "RETURN_RECEIPT_EXCEEDS_EXPECTED"
                );
              }

              await tx.returnItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: ri.id,
                  },
                },
                data: { receivedQty: sumReceived },
              });
              ri.receivedQty = sumReceived;
            }

            if (
              returnRequest.status === "APPROVED" ||
              returnRequest.status === "PICKUP_PENDING" ||
              returnRequest.status === "IN_TRANSIT"
            ) {
              await tx.returnRequest.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: returnRequest.id,
                  },
                },
                data: { status: "RECEIVED" },
              });
            }

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.RETURN_RECEIPT_RECORDED,
              resource: "ReturnRequest",
              resourceId: returnRequest.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                ...(dto.notes ? { notes: dto.notes } : {}),
              },
            });
          })
        ),
    });

    const hydratedReq = await fetchHydratedReturnRequestOutsideTx(
      tenantCtx.workspaceId,
      dto.returnRequestId
    );
    if (!hydratedReq) {
      throw new DomainNotFoundError("ReturnRequest not found in workspace", "RETURN_REQUEST_NOT_FOUND");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      returnRequest: hydratedReq,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 2 Operation 5: Explicit short-receipt closure (`closeShortReceipt`).
 * Closes remaining shipped-unreceived parcel quantities into `ReturnShipmentItem.shortReceivedQty`
 * and synchronizes `ReturnItem.shortReceivedQty`, transitioning to `CLOSED_UNRECEIVED` if 0 received.
 */
export async function closeShortReceipt(
  ctx: TenantContext,
  input: CloseShortReceiptInput
): Promise<ReturnMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(closeShortReceiptInputSchema, input);

  const auditIdempotencyKey = `ret:short:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.RETURN_SHORT_RECEIPT_CLOSED,
    resource: "ReturnShipment",
    resourceId: dto.returnShipmentId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      returnRequestId: dto.returnRequestId,
      returnShipmentId: dto.returnShipmentId,
      lines: (dto.lines ?? []).map((l) => ({
        returnShipmentItemId: l.returnShipmentItemId,
        shortReceivedQtyDelta: l.shortReceivedQtyDelta ?? null,
      })),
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

            const graph = await lockReturnRequestGraphInTx(
              tx,
              tenantCtx.workspaceId,
              dto.returnRequestId
            );

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "closeShortReceipt idempotencyKey payload mismatch"
                );
              }
              inTxIdempotent = true;
              return existingAudit;
            }

            const { returnRequest, returnItems, returnShipments, returnShipmentItems } = graph;
            const shipment = returnShipments.find((s) => s.id === dto.returnShipmentId);
            if (!shipment) {
              throw new DomainNotFoundError(
                "ReturnShipment not found on ReturnRequest in workspace",
                "RETURN_SHIPMENT_NOT_FOUND"
              );
            }
            if (shipment.status === "CANCELLED" || shipment.status === "LOST") {
              throw new DomainConflictError(
                `Cannot close short receipt on a ${shipment.status} ReturnShipment`,
                "INVALID_RETURN_SHIPMENT_STATE"
              );
            }

            const parcelLines = returnShipmentItems.filter(
              (rsi) => rsi.returnShipmentId === shipment.id
            );
            const parcelLineById = new Map(parcelLines.map((rsi) => [rsi.id, rsi]));

            const targetUpdates: Array<{ rsi: ReturnShipmentItem; delta: number }> = [];
            if (dto.lines && dto.lines.length > 0) {
              for (const line of dto.lines) {
                const rsi = parcelLineById.get(line.returnShipmentItemId);
                if (!rsi) {
                  throw new DomainNotFoundError(
                    `ReturnShipmentItem ${line.returnShipmentItemId} not found on ReturnShipment`,
                    "RETURN_SHIPMENT_ITEM_NOT_FOUND"
                  );
                }
                const remaining = rsi.shippedQty - rsi.receivedQty - rsi.shortReceivedQty;
                const delta = line.shortReceivedQtyDelta ?? remaining;
                if (delta <= 0 || delta > remaining) {
                  throw new DomainConflictError(
                    `Short receipt delta (${delta}) exceeds remaining shipped unreceived quantity (${remaining})`,
                    "INVALID_SHORT_RECEIPT_QTY"
                  );
                }
                targetUpdates.push({ rsi, delta });
              }
            } else {
              for (const rsi of parcelLines) {
                const remaining = rsi.shippedQty - rsi.receivedQty - rsi.shortReceivedQty;
                if (remaining > 0) {
                  targetUpdates.push({ rsi, delta: remaining });
                }
              }
            }

            if (targetUpdates.length === 0) {
              throw new DomainConflictError(
                "No unreceived shipped quantity remains to close short on this ReturnShipment",
                "NOTHING_TO_CLOSE_SHORT"
              );
            }

            const touchedReturnItemIds = new Set<string>();
            for (const { rsi, delta } of targetUpdates) {
              const nextShort = rsi.shortReceivedQty + delta;
              await tx.returnShipmentItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: rsi.id,
                  },
                },
                data: { shortReceivedQty: nextShort },
              });
              rsi.shortReceivedQty = nextShort;
              touchedReturnItemIds.add(rsi.returnItemId);
            }

            for (const ri of returnItems) {
              if (!touchedReturnItemIds.has(ri.id)) continue;
              const sumShort = returnShipmentItems
                .filter((rsi) => rsi.returnItemId === ri.id)
                .reduce((sum, rsi) => sum + rsi.shortReceivedQty, 0);

              await tx.returnItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: ri.id,
                  },
                },
                data: { shortReceivedQty: sumShort },
              });
              ri.shortReceivedQty = sumShort;
            }

            const allZeroReceivedAndClosed = returnItems.every(
              (ri) =>
                ri.receivedQty === 0 &&
                ri.receivedQty +
                  ri.lostInTransitQty +
                  ri.shortReceivedQty +
                  ri.cancelledUnshippedQty ===
                  ri.expectedQty
            );
            if (allZeroReceivedAndClosed) {
              await tx.returnRequest.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: returnRequest.id,
                  },
                },
                data: { status: "CLOSED_UNRECEIVED", closedAt: new Date() },
              });
            }

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.RETURN_SHORT_RECEIPT_CLOSED,
              resource: "ReturnShipment",
              resourceId: shipment.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                ...(dto.reason ? { reason: dto.reason } : {}),
              },
            });
          })
        ),
    });

    const hydratedReq = await fetchHydratedReturnRequestOutsideTx(
      tenantCtx.workspaceId,
      dto.returnRequestId
    );
    if (!hydratedReq) {
      throw new DomainNotFoundError("ReturnRequest not found in workspace", "RETURN_REQUEST_NOT_FOUND");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      returnRequest: hydratedReq,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

export { fetchHydratedReturnRequestOutsideTx as getReturnRequestById };

export interface ListReturnRequestsOptions {
  search?: string;
  status?: ReturnRequestStatus;
  returnType?: "CUSTOMER_RETURN" | "RTO";
  orderId?: string;
  page?: number;
  pageSize?: number;
}

export async function listReturnRequests(
  ctx: TenantContext,
  options: ListReturnRequestsOptions = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(Math.max(1, options.pageSize ?? 20), 100);
  const trimmedSearch = options.search?.trim();

  const where: Prisma.ReturnRequestWhereInput = {
    workspaceId: tenantCtx.workspaceId,
    ...(options.status ? { status: options.status } : {}),
    ...(options.returnType ? { returnType: options.returnType } : {}),
    ...(options.orderId ? { orderId: options.orderId } : {}),
    ...(trimmedSearch
      ? {
          OR: [
            { returnNumber: { contains: trimmedSearch, mode: "insensitive" } },
            { externalReturnId: { contains: trimmedSearch, mode: "insensitive" } },
            { order: { externalOrderId: { contains: trimmedSearch, mode: "insensitive" } } },
            { shipments: { some: { awbNumber: { contains: trimmedSearch, mode: "insensitive" } } } },
          ],
        }
      : {}),
  };

  const [total, items] = await Promise.all([
    prisma.returnRequest.count({ where }),
    prisma.returnRequest.findMany({
      where,
      include: {
        order: {
          select: {
            id: true,
            externalOrderId: true,
            channel: true,
            paymentMethod: true,
            orderedAt: true,
          },
        },
        items: { orderBy: { id: "asc" } },
        shipments: {
          orderBy: { id: "asc" },
          include: { items: { orderBy: { id: "asc" } } },
        },
      },
      orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return { items, total, page, pageSize };
}

export async function getReturnRequestDetail(
  ctx: TenantContext,
  returnRequestId: string
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const row = await prisma.returnRequest.findUnique({
    where: {
      workspaceId_id: {
        workspaceId: tenantCtx.workspaceId,
        id: returnRequestId,
      },
    },
    include: {
      order: {
        include: {
          items: { orderBy: { id: "asc" } },
          shipments: {
            orderBy: { id: "asc" },
            include: { items: { orderBy: { id: "asc" } } },
          },
        },
      },
      items: {
        orderBy: { id: "asc" },
        include: {
          orderItem: true,
          inspections: {
            orderBy: { inspectedAt: "desc" },
          },
        },
      },
      shipments: {
        orderBy: { createdAt: "asc" },
        include: {
          items: {
            orderBy: { id: "asc" },
            include: { returnItem: true },
          },
        },
      },
      refundTransactions: {
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!row) {
    throw new DomainNotFoundError("ReturnRequest not found in workspace", "RETURN_REQUEST_NOT_FOUND");
  }
  return row;
}
