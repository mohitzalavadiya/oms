# OMS Phase 3.5 Master Specification — Returns, Quality Control (QC) & Refunds

> **Status:** **PHASE 3.5 SPECIFICATION — APPROVED & FROZEN** (Product Owner Decisions D3.5-1 through D3.5-10 Approved on 2026-12-08; Batch 1 Implementation Authorized)  
> **Phase:** 3.5 (Returns, Quality Control & Refunds)  
> **Revision Date:** 2026-12-08  
> **Authoritative Baseline:** `PROJECT_MASTER_CONTEXT.md` v2.26.0; Frozen Phase 3.1J (`docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md`), Phase 3.2, Phase 3.3 (`docs/PHASE_3_3_MASTER_SPEC.md`), Phase 3.4 Batches 1–4 & Batch 6 Closure (`docs/PHASE_3_4_MASTER_SPEC.md`; Batch 5 Flipkart externally blocked/deferred)

---

## Classification Legend

- **`CONFIRMED EXISTING`**: Verified directly in repository source code, Prisma schema, migrations, or frozen specs.
- **`APPROVED DESIGN`**: Phase 3.5 architecture, schema, service, or UI design approved by the Product Owner and frozen for implementation.
- **`UNVERIFIED EXTERNAL`**: External marketplace API, webhook, or refund-execution capability not yet verified against official partner credentials or sandbox.
- **`PO DECISION REQUIRED`**: Material product, accounting, or infrastructure choice requiring explicit Product Owner sign-off before implementation.

---

## 1. Executive Summary

Phase 3.5 adds a unified, marketplace-neutral **Returns, Quality Control (QC), and Refunds** module on top of the frozen OMS core (`Order`, `OrderItem`, `Shipment`, `ShipmentItem`, `ShipmentDispatchItem`, `InventoryBalance`, `InventoryMovement`, and `AuditLog`).

This final consolidated specification resolves all architecture and mathematical consistency requirements:
1. **Conservative Fungible QC Reversal:** Distinguishes fungible `InventoryBalance` aggregate math from physical unit traceability and enforces `minReservableSinceInspection >= beforeReservable + q` (`minDamagedSinceInspection >= beforeDamaged + q`) so unrelated receipts never mask prior consumption.
2. **Restructured Delivery-Event Lock Acquisition:** Requires `correctDeliveryConfirmed` (to `RTO_INITIATED`) to resolve `Order`/`OrderItem` before acquiring any `Shipment` lock (`Order -> OrderItem -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> AuditLog`), preserving strict Phase 3.1J lock ordering across all `executeDeliveryTransition` callers.
3. **Complete Reversal Movement Provenance:** Enforces `REVERSAL.reversedOriginalMovementId === ORIGINAL.inventoryMovementId`, same inspection/workspace/variant/warehouse/bucket, exact inverse `qtyDelta`, and append-only immutability via role-qualified composite FK + partial unique index + scoped trigger.
4. **Mathematically Complete Refund Allocation:** Allocates `Order.totalAmount - SUM(OrderItem.lineTotal)` pro-rata across active `OrderItem`s without double-counting line discounts/taxes, using deterministic largest-remainder paise rounding (`OrderItem.id ASC`).
5. **Partial Recovery & Capacity Accounting:** Separates `disputeStatus` (`NONE | DISPUTED | PARTIALLY_RECOVERED | FULLY_RECOVERED`) and `recoveredAmount` from `RefundTransaction.status`, restoring capacity only on verified recovery.
6. **Multi-Item Parcel Receipt Locking:** Locks `ReturnRequest (id ASC) -> ReturnItem (id ASC) -> ReturnShipment (id ASC) -> ReturnShipmentItem (id ASC) -> AuditLog` atomically.

---

## 2. Verified Current Architecture & Gaps

### 2.1 Verified Existing Capabilities (`CONFIRMED EXISTING`)

| Area | File / Symbol | Verified Implementation Facts |
|---|---|---|
| **Global Lock Hierarchy** | `docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md` (§7.0, L50) | Frozen Batch 3–5 order: `InventoryBalance -> Order -> InventoryShortage -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> AuditLog`. |
| **Inventory Ledger & Fungibility** | `schema.prisma` (L148–169, L440–492); `inventory-ledger.service.ts` (L50–86, L446–505, L1005–1105) | `InventoryBalance` stores fungible totals (`onHandQty`, `damagedQty`, `reservedQty`, `safetyStockQty`) with **no** lot/serial/inspection sub-buckets. `MovementSourceType` defines `RETURN_RESTOCK`, `RETURN_DAMAGED`, `RETURN_INSPECTION_REVERSAL`, `DAMAGE_CORRECTION`, `DAMAGE_WRITEOFF`. `InventoryMovement` stores `beforeQty`, `afterQty`, `stockBucket`, `qtyDelta`, `sourceEventType`, `sourceEntityType`, `sourceEntityId`, `sourceEventId`, `idempotencyKey @unique`, `@@unique([workspaceId, id])`. Frozen formulas: `sellableQty = onHandQty - damagedQty`; `internalReservableQty = max(0, onHandQty - damagedQty - reservedQty)`; `marketplaceAvailableQty = max(0, onHandQty - damagedQty - reservedQty - safetyStockQty)`. |
| **Order & Item Monetary Fields** | `schema.prisma` (`Order` L552–587, `OrderItem` L590–622); `order.service.ts` (L195–255, L1327–1395) | `Order` has `paymentMethod`, `codCollectionStatus`, `subtotalAmount`, `discountAmount`, `taxAmount`, `shippingAmount`, `totalAmount`, `codCollectedAmount` (`Decimal(12,2) @default(0)`), and **no** gateway `capturedAmount`. `OrderItem` has `quantity`, `cancelledQty`, `unitPrice`, `discountAmount`, `taxAmount`, `lineTotal`, `estimatedUnitCostSnapshot`. `order.service.ts` L212 (`F.10`) does not force `totalAmount === SUM(lineTotal)`. |
| **ShipmentDispatchItem Reversals** | `schema.prisma` (`ShipmentDispatchItem` L695–726); `shipment.service.ts` (L2215–2372) | `entryType` is `DISPATCH \| REVERSAL`; `REVERSAL` rows reference their original `DISPATCH` row via composite FK `parentDispatchItemId` (`references: [workspaceId, id], onDelete: Restrict`). |
| **Delivery Transitions & RTO** | `delivery-event.service.ts` (L1085–1615); `shipment-helpers.internal.ts` (L397–400, L606–620) | `executeDeliveryTransition` is called by 9 exported functions (`recordCarrierHandover`, `correctCarrierHandover`, `recordCarrierReturnToSeller`, `recordDeliveryConfirmed`, `recordDeliveryFailed`, `recordDeliveryRetryAttempted`, `initiateRto`, `recordRtoReceived`, `correctDeliveryConfirmed`). Currently it locks `Shipment -> ShipmentItem -> ShipmentDispatchItem -> AuditLog` and atomically appends `AuditLog` (`action = 'RTO_RECEIVED'`, `idempotencyKey = "deliv:rtorecv:{wsId}:{d.id}:{eventId}"`) + updates `ShipmentItem.rtoReceivedQty += qty` (`0` stock change). |
| **Supabase Storage** | Repository-wide search | Zero `.storage.`, `createSignedUrl`, or `oms-qc-evidence` bucket code exists in the repo. |
| **Marketplace Gates & UI** | `constants.ts` (L369–403); `AppSidebar.tsx` (L109–120); `ReturnsListClient.tsx` | `AMAZON`, `FLIPKART`, `MEESHO` all have `connectionEnabled: false`. `/returns/rto` is wired; `/returns` is a `useState([])` placeholder. |

### 2.2 Gaps Addressed by Phase 3.5
1. Zero Return, ReturnShipment, ReturnShipmentItem, ReturnInspection, ReturnInspectionMovement, ReturnInspectionDispatchAllocation, QCEvidence, RefundTransaction, or RefundItem tables exist in `schema.prisma`.
2. `inventory-ledger.service.ts` has no return-inspection posting or reversal helpers.
3. `executeDeliveryTransition` does not yet acquire `Order -> OrderItem` before `Shipment` for `correctDeliveryConfirmed`, and `reverseShipmentDispatch` does not yet guard consumed dispatch cost capacity.

---

## 3. Product Scope & End-to-End Workflow (`APPROVED DESIGN`)

```mermaid
flowchart LR
  subgraph Origin["1. Return Origin"]
    CIR["Customer-Initiated Return (CIR)\nPool: deliveredQty"]
    RTO["Carrier RTO\nAuthoritative RTO_RECEIVED AuditLog\n+ ShipmentItem.rtoReceivedQty"]
  end

  subgraph Logistics["2. Parcel Allocation & Receipt"]
    AUTH["ReturnRequest\nREQUESTED -> APPROVED"]
    PARCEL["ReturnShipment & ReturnShipmentItem\n0 <= shippedQty <= expectedQty\n(DELIVERED != Physically Received)"]
    RECV["Warehouse Receipt\nReturnShipmentItem.receivedQty += q\nReturnItem.receivedQty = SUM(parcel)\n0 Stock Change"]
  end

  subgraph QC["3. Quality Control (Received Units Only)"]
    INSP["ReturnInspection (ACTIVE)\nReturnInspectionDispatchAllocation"]
    DISP{"Disposition"}
    D1["RESTOCK -> ON_HAND +q"]
    D2["DAMAGED / REPAIR / QUARANTINE -> ON_HAND +q & DAMAGED +q"]
    D3["SCRAP -> RETURN_DAMAGED +q, then DAMAGE_WRITEOFF -q"]
    D4["CLAIM_REJECTED -> 0 Ledger + Explicit Custody State"]
  end

  subgraph Refund["4. Independent Refund Tracking"]
    REF["RefundTransaction & RefundItem\nPro-Rata Item Ceilings & Partial Recovery"]
  end

  CIR --> AUTH --> PARCEL --> RECV
  RTO --> |"Explicit createReturnFromRto"| RECV
  RECV --> INSP --> DISP
  DISP --> D1
  DISP --> D2
  DISP --> D3
  DISP --> D4
  CIR -. "Independent lifecycle" .-> REF
```

---

## 4. Return Quantity, Delivery-Event Locking & Parcel Accounting (`APPROVED DESIGN`)

### 4.1 Disjoint CIR / RTO Pools & `executeDeliveryTransition` Lock Restructuring
On `ShipmentItem` (`CONFIRMED EXISTING`), `deliveredQty + deliveryFailedQty + rtoInitiatedQty <= handedOverQty` holds by PostgreSQL `CHECK`, so delivered and RTO pools are **strictly disjoint**.

Under `Order -> OrderItem` `FOR UPDATE` locks:
- `activeCirQty(oi) = SUM(ReturnItem.expectedQty)` where `ReturnRequest.returnType = 'CUSTOMER_RETURN'` and `ReturnRequest.status NOT IN ('CANCELLED', 'REJECTED')`.
- `activeRtoQty(oi) = SUM(ReturnItem.expectedQty)` where `ReturnRequest.returnType = 'RTO'` and `ReturnRequest.status NOT IN ('CANCELLED', 'REJECTED')`.
- **`cirEligibleQty(oi) = SUM(ShipmentItem.deliveredQty) - activeCirQty(oi)`** (`>= 0`).
- **`rtoEligibleQty(oi) = SUM(ShipmentItem.rtoReceivedQty) - activeRtoQty(oi)`** (`>= 0`).
- `CLOSED` / `CLOSED_UNRECEIVED` requests remain permanently in `activeCirQty`/`activeRtoQty`. Only `CANCELLED` (pre-receipt, `receivedQty == 0`) and `REJECTED` release `expectedQty`.

#### Required `executeDeliveryTransition` Restructuring (Preserves Phase 3.1J Lock Order)
In `delivery-event.service.ts`:
- For the 8 standard custody/delivery callers (`recordCarrierHandover`, `correctCarrierHandover`, `recordCarrierReturnToSeller`, `recordDeliveryConfirmed`, `recordDeliveryFailed`, `recordDeliveryRetryAttempted`, `initiateRto`, `recordRtoReceived`): they do **not** touch `Order`, `OrderItem`, or `Return*`, so their lock sequence remains `Shipment -> ShipmentItem -> ShipmentDispatchItem -> AuditLog` (exact ascending subsequence of §8.1). Duplicate `RTO_RECEIVED` events are blocked by `"deliv:rtorecv:{wsId}:{d.id}:{eventId}"` `AuditLog.idempotencyKey @unique`, never incrementing `rtoReceivedQty` twice.
- For **`correctDeliveryConfirmed`** (specifically when `correctionDestination === 'RTO_INITIATED'`): `executeDeliveryTransition` MUST **not** acquire `Shipment` first and `Order`/`OrderItem` later. Instead, before acquiring any `Shipment` lock:
  1. Resolve `orderId` and all affected `orderItemIds` **read-only** outside locks from `Shipment` / `ShipmentItem`.
  2. Acquire `Order` (`FOR UPDATE`).
  3. Acquire all affected `OrderItem`s in **ascending `id` order** (`FOR UPDATE`).
  4. Acquire `Shipment` (`FOR UPDATE`), `ShipmentItem`s (`id ASC`, `FOR UPDATE`), and `ShipmentDispatchItem`s (`id ASC`, `FOR UPDATE`).
  5. Acquire active CIR `ReturnRequest` (`id ASC`, `FOR UPDATE`) and `ReturnItem` (`id ASC`, `FOR UPDATE`) rows for those `OrderItem`s.
  6. Acquire `AuditLog` locks (`id ASC`, `FOR UPDATE`).
  7. **Re-read and validate** under held locks that `shipment.orderId === orderId`, all `shipmentItem.orderItemId`s belong to the locked `OrderItem`s, and `SUM(ShipmentItem.deliveredQty) - q >= activeCirQty(oi)` (otherwise throw `409 DomainConflictError`).
  8. Apply the `ShipmentItem` counter update and `AuditLog` insert atomically with `withSerializableRetry`.

### 4.2 Authoritative RTO-Received Source & `createReturnFromRto`
- `AuditLog` (`action = 'RTO_RECEIVED'`, `resource = 'ShipmentDispatchItem'`, `idempotencyKey = "deliv:rtorecv:{wsId}:{d.id}:{eventId}"`) is the append-only source event, and `executeDeliveryTransition` atomically maintains `ShipmentItem.rtoReceivedQty` (`SUM(RTO_RECEIVED.qty) === ShipmentItem.rtoReceivedQty`).
- `recordRtoReceived` remains **unchanged**. Explicit `createReturnFromRto` links `ReturnItem.sourceDeliveryAuditLogId` (1-to-1 partial unique `(workspaceId, sourceDeliveryAuditLogId) WHERE sourceDeliveryAuditLogId IS NOT NULL`) to `AuditLog.id`, setting `ReturnItem.expectedQty = event.qty` under `Order -> OrderItem -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> AuditLog` locks. Partial RTO receipts across distinct `RTO_RECEIVED` events create distinct `auditLogId`s and never double-count.

### 4.3 `ReturnShipmentItem` — Multi-Item Locking, Authoritative Receipt & Disjoint Outcomes
Every physical receipt requires `ReturnShipment` + `ReturnShipmentItem` (**D3.5-7**, Option A; walk-ins atomically create `ReturnShipment(carrierName = 'DIRECT_HANDOFF', status = 'DELIVERED')` + `ReturnShipmentItem`).
- **Deterministic Multi-Item Locking (`recordReturnReceipt` & `closeShortReceipt`):**
  `ReturnRequest (id ASC) -> ReturnItem (id ASC) -> ReturnShipment (id ASC) -> ReturnShipmentItem (id ASC) -> AuditLog`.
  All `ReturnShipmentItem.receivedQty` updates and `ReturnItem.receivedQty` projections run atomically in one `prisma.$transaction`. Carrier `DELIVERED` never mutates `receivedQty`.
- **Authoritative Parcel Counters (`ReturnShipmentItem`, PostgreSQL `CHECK`):**
  `expectedQty > 0`, `0 <= shippedQty <= expectedQty`, `0 <= receivedQty <= shippedQty`, `0 <= shortReceivedQty <= shippedQty - receivedQty`.
  Derived: `shippedUnreceivedQty = shippedQty - receivedQty - shortReceivedQty`; `allocatedUnshippedQty = expectedQty - shippedQty`.
- **Synchronized `ReturnItem` Projection & Disjoint Outcomes:**
  - `receivedQty` (`= SUM(ReturnShipmentItem.receivedQty)`), `lostInTransitQty` (only `shippedUnreceivedQty` on `LOST` parcels; unshipped units are NEVER marked lost), `shortReceivedQty` (`= SUM(ReturnShipmentItem.shortReceivedQty)`), `cancelledUnshippedQty` (closed unshipped/unallocated units).
  - Exact closure conservation: `receivedQty + lostInTransitQty + shortReceivedQty + cancelledUnshippedQty === expectedQty` AND `restockedQty + damagedQty + rejectedQty + scrappedQty === receivedQty`.
  - When `receivedQty == 0` and `lostInTransitQty + cancelledUnshippedQty == expectedQty`, `ReturnRequest` transitions directly to terminal `CLOSED_UNRECEIVED`.

---

## 5. Quality Control (QC), Fungible Reversal & Custody (`APPROVED DESIGN`)

### 5.1 QC Dispositions (Received Units Only; `MISSING` Excluded)

| Disposition | Physical Custody | `ON_HAND` | `DAMAGED` | `sellableQty` | `MovementSourceType` | Subsequent Resolution |
|---|---|---|---|---|---|---|
| **`RESTOCK`** | Sellable stock | `+q` | `0` | `+q` | `RETURN_RESTOCK` | Available for reservation/dispatch |
| **`DAMAGED`** | Damaged stock | `+q` | `+q` | `0` | `RETURN_DAMAGED` | `DAMAGE_CORRECTION` or `DAMAGE_WRITEOFF` |
| **`REPAIR`** *(D3.5-1)* | Non-sellable hold | `+q` | `+q` | `0` | `RETURN_DAMAGED` | `DAMAGE_CORRECTION` or `DAMAGE_WRITEOFF` |
| **`QUARANTINE`** *(D3.5-1)* | Dispute hold | `+q` | `+q` | `0` | `RETURN_DAMAGED` | `DAMAGE_CORRECTION` or `DAMAGE_WRITEOFF` |
| **`SCRAP`** *(D3.5-2)* | Disposed unsalvageable | `+q` then `-q` (net `0`) | `+q` then `-q` (net `0`) | `0` | `RETURN_DAMAGED` then `DAMAGE_WRITEOFF` | Irreversible auditable custody + write-off |
| **`CLAIM_REJECTED`** | Rejected item | `0` | `0` | `0` | *(None)* | Explicit custody lifecycle (§5.5) |

### 5.2 `ReturnInspectionMovement` — Complete Reversal Provenance
- Fields: `id`, `workspaceId`, `returnInspectionId`, `inventoryMovementId`, `movementRole` (`'ORIGINAL' | 'REVERSAL'`), `reversedOriginalLinkId?`, `reversedOriginalRole?`, `reversedOriginalMovementId?`, `createdAt`.
- **PostgreSQL Constraints:**
  - `@@unique([workspaceId, id, movementRole])`, `@@unique([workspaceId, inventoryMovementId])`.
  - Partial unique index `(workspaceId, reversedOriginalLinkId) WHERE reversedOriginalLinkId IS NOT NULL`.
  - `CHECK ((movementRole = 'ORIGINAL' AND reversedOriginalLinkId IS NULL AND reversedOriginalRole IS NULL AND reversedOriginalMovementId IS NULL) OR (movementRole = 'REVERSAL' AND reversedOriginalLinkId IS NOT NULL AND reversedOriginalRole = 'ORIGINAL' AND reversedOriginalMovementId IS NOT NULL AND inventoryMovementId <> reversedOriginalMovementId))`.
  - Role-qualified composite FK `(workspaceId, reversedOriginalLinkId, reversedOriginalRole) REFERENCES ReturnInspectionMovement (workspaceId, id, movementRole) ON DELETE RESTRICT`, plus composite FKs to `ReturnInspection` and `InventoryMovement` (`[workspaceId, inventoryMovementId]`, `[workspaceId, reversedOriginalMovementId]`), all `onDelete: Restrict`.
- **Scoped Database Trigger (`ReturnInspectionMovement_integrity_trg`, `BEFORE INSERT OR UPDATE OR DELETE`):**
  1. Rejects all `UPDATE` and `DELETE` on `ReturnInspectionMovement` (and blocks `UPDATE`/`DELETE` on referenced `InventoryMovement` rows).
  2. For `REVERSAL`, explicitly enforces **`NEW.reversedOriginalMovementId = origLink.inventoryMovementId`**, `origLink.movementRole = 'ORIGINAL'`, same `workspaceId` & `returnInspectionId`, same `warehouseId`, `productVariantId`, `stockBucket`, `revMov.qtyDelta = -origMov.qtyDelta`, `origMov.sourceEntityType = 'ReturnInspection'`, `origMov.sourceEntityId = NEW.returnInspectionId`, `revMov.sourceEntityType = 'ReturnInspection'`, `revMov.sourceEntityId = NEW.returnInspectionId`, and `revMov.sourceEventType = 'RETURN_INSPECTION_REVERSAL'`.

### 5.3 Deterministic Fungible Inventory Baseline & Fail-Closed Reversal Policy
Because `InventoryBalance` is **fungible** (`CONFIRMED EXISTING`), physical unit traceability is not claimed. Under `InventoryBalance -> ... -> ReturnInspection` `FOR UPDATE` locks, `reverseReturnInspection` executes **all-or-nothing** reversal only after a deterministic full-ledger replay proves zero post-inspection dip below the inspection's post-movement baseline:
1. Reject `409` if `ReturnInspection.status === 'REVERSED'` or disposition is `SCRAP` (`INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE`).
2. **Deterministic Full-Vector Ledger Replay (Zero-Initialized Origin):**
   - Load **all** `InventoryMovement` rows for `(workspaceId, warehouseId, productVariantId)` in deterministic `(createdAt ASC, id ASC)` order (serialized by `InventoryBalance FOR UPDATE`).
   - Initialize the 4-bucket vector `(onHand = 0, damaged = 0, reserved = 0, safetyStock = 0)`. Do **not** assume an arbitrary current balance establishes historical baseline.
   - Replay every movement `m`: verify `m.beforeQty === running[m.stockBucket]`, `m.afterQty === running[m.stockBucket] + m.qtyDelta`, and `m.afterQty >= 0` (covering `OPENING_STOCK`, `STOCK_RECEIPT`, `MANUAL_ADJUSTMENT`, `ORDER_RESERVE`, `RESERVATION_RELEASE`, `SHIPMENT_DISPATCH`, `DISPATCH_REVERSAL`, `RETURN_RESTOCK`, `RETURN_DAMAGED`, `RETURN_INSPECTION_REVERSAL`, `DAMAGE_CORRECTION`, `DAMAGE_WRITEOFF`, `SAFETY_STOCK_ADJUSTMENT`). Update `running[m.stockBucket] = m.afterQty`.
   - Group multi-bucket movements from the same atomic event (`sourceEventType`, `sourceEntityId`, `sourceEventId`, `createdAt`) so `runningReservable = running.onHand - running.damaged - running.reserved` and `running.damaged` are evaluated at transaction boundaries.
   - Record the exact reconstructed vector immediately before (`beforeVector`) and after (`afterVector`) the inspection's original movement(s), and track `minReservableSinceInspection` and `minDamagedSinceInspection` across all subsequent transaction boundaries.
   - Verify final reconciliation: `running.onHand === balance.onHandQty && running.damaged === balance.damagedQty && running.reserved === balance.reservedQty && running.safetyStock === balance.safetyStockQty`.
   - **Fail-Closed Gate:** If the ledger has no movements, a `beforeQty`/`afterQty` mismatch, a negative bucket, missing original inspection movements, or fails final balance reconciliation, reject `409 INSPECTION_REVERSAL_LEDGER_INCONSISTENT`. *(Any future bounded checkpoint/sequence optimization would require separate PO schema approval and is not part of Phase 3.5.)*
3. **For `RESTOCK` (`ON_HAND +q`):** Require **`minReservableSinceInspection >= afterReservable`** (`= beforeReservable + q`) **AND** `computeInternalReservableQty(balance) >= q`. (Prevents pre-existing surplus `10` + inspection `2` → consume `2` → receipt `5` from passing.)
4. **For `DAMAGED` / `REPAIR` / `QUARANTINE` (`ON_HAND +q` & `DAMAGED +q`):** Require **`minDamagedSinceInspection >= afterDamaged`** (`= beforeDamaged + q`) **AND** `balance.damagedQty >= q && balance.onHandQty >= q`.
5. **For `CLAIM_REJECTED` (`0` ledger):** Reversible only while `rejectedCustodyStatus === 'HELD_REJECTED_CUSTODY'`.

### 5.4 Relational Dispatch Cost Capacity & Reversal Guard (`ReturnInspectionDispatchAllocation`)
- `netDispatchQty(d) = d.dispatchQty - SUM(r.dispatchQty WHERE r.entryType = 'REVERSAL' AND r.parentDispatchItemId = d.id)` (`parentDispatchItemId` verified in `schema.prisma` L708).
- `availableAttrQty(d) = netDispatchQty(d) - SUM(a.allocatedQty WHERE a.shipmentDispatchItemId = d.id AND a.returnInspection.status = 'ACTIVE')`.
- `reverseShipmentDispatch` (`shipment.service.ts`) must lock `ReturnInspectionDispatchAllocation` and reject `409` if `reverseQty > availableAttrQty(d)`.
- `FALLBACK_ESTIMATED_COST` is allowed **ONLY** when `COUNT(DISPATCH rows for orderItemId) === 0`; if dispatch rows exist (`> 0`) and `SUM(availableAttrQty) < inspectedQty`, reject `409 INSUFFICIENT_DISPATCH_COST_CAPACITY`.

### 5.5 `CLAIM_REJECTED` Physical Custody Lifecycle
`rejectedCustodyStatus`: `HELD_REJECTED_CUSTODY` → `RETURNED_TO_BUYER | RETURNED_TO_MARKETPLACE | DISPOSED_BY_SELLER` via `recordRejectedClaimCustodyOutcome` (`AuditLog`: `RETURN_REJECTED_CUSTODY_UPDATED`), never mutating `InventoryBalance`.

---

## 6. Refund Allocation, Recovery & Concurrent Capacity (`APPROVED DESIGN`)

### 6.1 Mathematically Complete Order-Item Refundable Allocation
Per `schema.prisma` L566–608 and `order.service.ts` L202–255 (`F.10`):
1. **Per-Item Base Values:**
   - `grossLineValue(oi) = ROUND(oi.unitPrice * oi.quantity, 2, HALF_UP)`
   - `lineDiscount(oi) = oi.discountAmount`
   - `lineTax(oi) = oi.taxAmount`
   - `fullLineNetValue(oi) = oi.lineTotal` (already net of line-level `discountAmount` and inclusive of line-level `taxAmount` — **never applied twice**).
2. **Cancelled vs Active Line Value:**
   - If `oi.quantity === 0` or `oi.quantity - oi.cancelledQty === 0`: `activeLineValue(oi) = 0.00`, `cancelledLineValue(oi) = oi.lineTotal`.
   - Else: `activeLineValue(oi) = ROUND(oi.lineTotal * (oi.quantity - oi.cancelledQty) / oi.quantity, 2, HALF_UP)`, `cancelledLineValue(oi) = oi.lineTotal - activeLineValue(oi)`.
3. **Order-Level Shared Adjustments (No Double-Counting):**
   - `fullLineSum = SUM(OrderItem.lineTotal)`, `activeLineSum = SUM(activeLineValue(oi))`.
   - `sharedOrderAdjustment = Order.totalAmount - fullLineSum` (captures order-level shipping + order-level tax - order-level discount not already inside `lineTotal`).
   - `activeSharedAdjustment = (fullLineSum > 0) ? ROUND(sharedOrderAdjustment * activeLineSum / fullLineSum, 2, HALF_UP) : 0.00` (cancelled items do **not** receive `activeSharedAdjustment`, and cancelled value is **not** redistributed).
4. **Deterministic Largest-Remainder Paise Allocation:**
   - Convert `activeSharedAdjustment` to integer paise (`P_adj = Math.round(activeSharedAdjustment * 100)`).
   - For each active `OrderItem` (`activeLineValue(oi) > 0`), exact share in paise is `exact_i = P_adj * activeLineValue(oi) / activeLineSum`.
   - Take `base_i = Math.trunc(exact_i)` (toward zero) and `rem_i = Math.abs(exact_i - base_i)`.
   - Distribute `remainingPaise = P_adj - SUM(base_i)` in `sign(P_adj)` increments of `1` paise sorted by `rem_i DESC`, tie-breaker `OrderItem.id ASC`.
   - `itemRefundableCeiling(oi) = max(0.00, activeLineValue(oi) + allocatedAdjustment_i)` (zero-value lines get `0.00`).
   - **Exact Reconciliation:** `SUM(itemRefundableCeiling(oi)) === activeLineSum + activeSharedAdjustment` (`=== Order.totalAmount` when `cancelledQty == 0`).

#### Mandatory Worked Numerical Example
- **Order:**
  - `Item A` (`oi_1`): `unitPrice=500.00`, `qty=2`, `cancelledQty=0`, `item.discount=100.00`, `item.tax=90.00` → `gross=1000.00`, `lineTotal = 1000.00 - 100.00 + 90.00 = 990.00`.
  - `Item B` (`oi_2`): `unitPrice=300.00`, `qty=3`, `cancelledQty=1`, `item.discount=0.00`, `item.tax=54.00` → `gross=900.00`, `lineTotal = 900.00 + 54.00 = 954.00` (`318.00/unit`).
  - `fullLineSum = 1944.00`. Order-level promo discount `150.00`, order-level tax `18.00`, shipping `60.00` → `Order.totalAmount = 1944.00 - 150.00 + 18.00 + 60.00 = 1872.00`.
  - `sharedOrderAdjustment = 1872.00 - 1944.00 = -72.00`.
- **Cancelled & Active Line Values:**
  - `Item A`: `activeLineValue = 990.00`, `cancelledLineValue = 0.00`.
  - `Item B`: `activeLineValue = ROUND(954.00 * 2 / 3, 2) = 636.00`, `cancelledLineValue = 318.00`.
  - `activeLineSum = 1626.00`.
  - `activeSharedAdjustment = ROUND(-72.00 * 1626.00 / 1944.00, 2) = ROUND(-60.2222..., 2) = -60.22` (`-6022` paise). *(Cancelled share `-11.78` is not redistributed; `318.00 - 11.78 = 306.22` cancelled net value.)*
- **Largest-Remainder Paise Allocation (`-6022` paise):**
  - `Item A`: `-6022 * 990 / 1626 = -3666.5301...` → `trunc = -3666`, `rem = 0.5301`.
  - `Item B`: `-6022 * 636 / 1626 = -2355.4698...` → `trunc = -2355`, `rem = 0.4698`.
  - Sum of `trunc` = `-6021`; remaining `-1` paise goes to `Item A` (`0.5301 > 0.4698`) → `Item A = -36.67`, `Item B = -23.55` (`-36.67 + -23.55 = -60.22` exact!).
- **Final Refundable Ceilings & Reconciliation:**
  - `Item A ceiling = 990.00 - 36.67 = 953.33`
  - `Item B ceiling = 636.00 - 23.55 = 612.45`
  - **Total Active Ceiling:** `953.33 + 612.45 = 1565.78` (`=== 1626.00 - 60.22`; and `1565.78 + 306.22 = 1872.00 === Order.totalAmount`).

### 6.2 Authoritative Order-Level Refund Ceilings & Canonical Commitment Formula
- **`activeOrderCeiling`:** `SUM(itemRefundableCeiling(oi))` (from §6.1).
- **COD (`COD`):** `codOrderCeiling = MIN(activeOrderCeiling, Order.codCollectedAmount)`, where `Order.codCollectedAmount` is updated solely via `updateOrderCodStatus` (`order.service.ts` L1327, strict `AuditLog` + `idempotencyKey`). `UNVERIFIED` → `0.00` (`409`); both `PARTIALLY_COLLECTED` and `COLLECTED` use `codOrderCeiling`.
- **Prepaid (`PREPAID`):** `Order` has no gateway `capturedAmount` field (`CONFIRMED EXISTING`). Per approved **D3.5-10**, manual prepaid orders without verified capture evidence fail closed (`409 PREPAID_CAPTURE_UNVERIFIED`), and marketplace prepaid refunds require verified contractual evidence and use the applicable contractual ceiling (`activeOrderCeiling`). Do not invent a captured amount or add an unverified gateway field on `Order`.
- **Canonical Commitment Formula (Single Authoritative Definition — Zero Double-Subtraction):**
  - `outstandingItemCommitment(ri) = ri.amount - ri.recoveredAmount`
  - `outstandingHeaderCommitment(rt) = rt.permittedHeaderAdjustmentAmount - rt.recoveredHeaderAdjustmentAmount`
  - For transactions with `rt.status IN ('REQUESTED', 'APPROVED', 'PENDING', 'INITIATED', 'COMPLETED')`:
    `committedContribution(rt) = SUM(outstandingItemCommitment(ri)) + outstandingHeaderCommitment(rt)` (`=== rt.totalRefundAmount - rt.recoveredAmount`)
  - For transactions with `rt.status IN ('FAILED', 'REJECTED', 'REVERSED')`:
    `committedContribution(rt) = 0.00`
  - **`committedRefunds(order) = SUM(committedContribution(rt))`**
  - Because `outstandingItemCommitment` and `outstandingHeaderCommitment` already net out `recoveredAmount` and `recoveredHeaderAdjustmentAmount`, recovery is **never** subtracted a second time. When item allocations and the header adjustment have different recovery histories, each item's `remainingCommittedItemAmount` and `remainingCommittedHeaderAdjustment` decrease independently while their sum always equals `rt.totalRefundAmount - rt.recoveredAmount`.
- **Dual Capacity Invariants (Enforced on Creation & Every Capacity-Increasing Transition):**
  1. Per-`OrderItem`: `SUM(outstandingItemCommitment(ri) for oi across committed rt) + proposedItemAmount <= itemRefundableCeiling(oi)`
  2. Aggregate order-level: `committedRefunds(order) + proposedNewCommitment <= approvedOrderRefundCeiling`

### 6.3 Status × Dispute Capacity Matrix, `FAILED -> PENDING` Revalidation & Recovery
- **Two-Field Separation:** `RefundTransaction.status` tracks the transaction lifecycle; `RefundTransaction.disputeStatus` (`NONE | DISPUTED | PARTIALLY_RECOVERED | FULLY_RECOVERED`) tracks the dispute/recovery lifecycle; `REVERSED` is the terminal transaction status after full verified recovery (never a substitute for `FULLY_RECOVERED`).

| `status` | `disputeStatus` | `recoveredAmount` Constraint | Committed Capacity |
|---|---|---|---|
| `REQUESTED \| APPROVED \| PENDING \| INITIATED` | `NONE` | `= 0.00` | `totalRefundAmount` |
| `COMPLETED` | `NONE` | `= 0.00` (`disputedAmount = 0.00`) | `totalRefundAmount` |
| `COMPLETED` | `DISPUTED` | `= 0.00` (`0 < disputedAmount <= totalRefundAmount`) | `totalRefundAmount` *(dispute restores `0.00`)* |
| `COMPLETED` | `PARTIALLY_RECOVERED` | `0 < recoveredAmount < totalRefundAmount` (`0 <= disputedAmount <= totalRefundAmount - recoveredAmount`) | `SUM(outstandingItemCommitment) + outstandingHeaderCommitment` |
| `REVERSED` | `FULLY_RECOVERED` | `= totalRefundAmount` (`disputedAmount = 0.00`) | `0.00` *(terminal)* |
| `REJECTED` | `NONE` | `= 0.00` (`disputedAmount = 0.00`) | `0.00` *(terminal)* |
| `FAILED` | `NONE` | `= 0.00` (`disputedAmount = 0.00`) | `0.00` *(subject to locked retry revalidation)* |

- **`disputedAmount` Semantics & Boundaries:** `disputedAmount` (`Decimal(12,2) @default(0)`) represents the **currently disputed unrecovered amount** (not a cumulative historical counter). Valid bounds: `0 <= disputedAmount <= totalRefundAmount - recoveredAmount`; `disputedAmount = 0` when `disputeStatus IN ('NONE', 'FULLY_RECOVERED')`; `disputedAmount > 0` when `disputeStatus = 'DISPUTED'`. Reducing or closing `disputedAmount` *without* verified recovery (e.g., dispute lost by seller) leaves `recoveredAmount` unchanged and **never** restores refund capacity.
- **Invalid Combinations (Rejected by PostgreSQL `CHECK` & Service):** Any `disputeStatus <> 'NONE'` when `status <> 'COMPLETED' AND status <> 'REVERSED'`; `status = 'REVERSED'` without `disputeStatus = 'FULLY_RECOVERED'`, `recoveredAmount === totalRefundAmount`, and `disputedAmount = 0.00` (and vice versa); `disputeStatus = 'PARTIALLY_RECOVERED'` outside `0 < recoveredAmount < totalRefundAmount`; `disputeStatus = 'NONE'` with `recoveredAmount > 0` or `disputedAmount > 0`; `disputedAmount > totalRefundAmount - recoveredAmount`.
- **Capacity-Increasing Transitions (`recordRefundTransaction` & `FAILED -> PENDING` in `updateRefundStatus`):**
  - `REQUESTED -> APPROVED -> PENDING -> INITIATED -> COMPLETED` do **not** increase commitment (capacity is already committed at `REQUESTED`).
  - **`FAILED -> PENDING` Retry Revalidation:** Must acquire `Order -> OrderItem (id ASC) -> ReturnRequest? -> ReturnItem? -> RefundTransaction -> RefundItem (id ASC) -> AuditLog`, re-read all committed `RefundTransaction`/`RefundItem` rows and ceilings under lock, and verify **both**:
    1. For **every** affected `OrderItem` (`oi`) in the failed transaction's `RefundItem` allocations:
       `existingOutstandingItemCommitment(oi) + failedTransactionOutstandingItemCommitment(oi) <= itemRefundableCeiling(oi)`
       *(calculated strictly from the failed transaction's actual `RefundItem` rows for `oi`, never from aggregate `totalRefundAmount`)*.
    2. For the **order**:
       `committedRefunds(order) + failedTransactionTotalOutstandingCommitment <= approvedOrderRefundCeiling`
       *(where `failedTransactionTotalOutstandingCommitment = SUM(ri.amount - ri.recoveredAmount) + (failedTx.permittedHeaderAdjustmentAmount - failedTx.recoveredHeaderAdjustmentAmount)`)*.
    Only if both checks pass does `updateRefundStatus` transition `FAILED -> PENDING` (incrementing `retryCount`); otherwise it rejects `409 REFUND_CAPACITY_EXCEEDED` and leaves `status = 'FAILED'`. Idempotent via `AuditLog.idempotencyKey` + `withSerializableRetry`.
- **Explicit Recovery Allocation & Cross-Row Reconciliation (`recordRefundRecovery`):**
  - A normal row-level `CHECK` constraint **cannot** enforce sums across child `RefundItem` rows. Therefore, **both** `RefundTransaction.totalRefundAmount = SUM(RefundItem.amount) + RefundTransaction.permittedHeaderAdjustmentAmount` **and** `RefundTransaction.recoveredAmount = SUM(RefundItem.recoveredAmount) + RefundTransaction.recoveredHeaderAdjustmentAmount` are enforced by:
    1. **Transactional Service Validation:** Before and after updating `RefundItem.recoveredAmount` and `RefundTransaction` under `Order -> OrderItem -> RefundTransaction -> RefundItem -> AuditLog` locks, verifying `SUM(itemAllocations.amount) + headerAdjustmentRecoveryAmount === recoveryAmount` (else `409`), `ri.recoveredAmount + alloc.amount <= ri.amount`, and `rt.recoveredHeaderAdjustmentAmount + headerAdjustmentRecoveryAmount <= rt.permittedHeaderAdjustmentAmount` (else `409 REFUND_OVER_RECOVERY`).
    2. **PostgreSQL `DEFERRABLE INITIALLY DEFERRED` Constraint Trigger (`RefundTransaction_recovery_reconcile_trg`):** Fires `AFTER INSERT OR UPDATE OR DELETE` on `RefundItem` and `AFTER INSERT OR UPDATE` on `RefundTransaction` (`FOR EACH ROW`, workspace-scoped by `[workspaceId, refundTransactionId]` / `[workspaceId, id]`). On child or parent changes, locks parent `RefundTransaction` (`FOR UPDATE`, compatible with §8.1 since `RefundTransaction` precedes `RefundItem` and is already locked by the service), permits temporary intermediate updates inside an atomic transaction, and rejects (`RAISE EXCEPTION`) at `COMMIT` if either `RefundTransaction.totalRefundAmount <> COALESCE(SUM(RefundItem.amount), 0) + RefundTransaction.permittedHeaderAdjustmentAmount` or `RefundTransaction.recoveredAmount <> COALESCE(SUM(RefundItem.recoveredAmount), 0) + RefundTransaction.recoveredHeaderAdjustmentAmount`. Safely serializes concurrent child allocations, concurrent recovery updates, and parent updates racing with child inserts without deadlocks or lock-order inversions.
    3. **`RefundItem` Append-Only & Identity/Quantity Immutability (`RefundItem_identity_immutable_trg`):** `RefundItem` rows are **append-only after insertion** (unwanted `REQUESTED` refunds are terminated via `RefundTransaction.status = 'REJECTED'`, never by deleting child rows). Enforced in PostgreSQL by an immediate `BEFORE UPDATE OR DELETE` trigger (`RAISE EXCEPTION` on **any `DELETE`**, including `recoveredAmount = 0`, and on any `UPDATE` where `id`, `workspaceId`, `orderId`, `refundTransactionId`, `orderItemId`, `returnItemId`, `quantity`, `amount`, or `createdAt` `IS DISTINCT FROM` its `OLD` value). **`recoveredAmount`** (plus `updatedAt` if present) is the **only** mutable column after insertion, permitted solely through `recordRefundRecovery` within `0 <= recoveredAmount <= amount` and `RefundTransaction_recovery_reconcile_trg`.
    4. **Order-Scoped Composite Foreign Keys on `RefundTransaction` & `RefundItem` (`ON DELETE RESTRICT`):**
       - `RefundTransaction` references `Order` via `[workspaceId, orderId] -> Order(workspaceId, id)` and exposes `@@unique([workspaceId, orderId, id])` alongside `@@unique([workspaceId, id])`.
       - `OrderItem` exposes `@@unique([workspaceId, orderId, id])` alongside `@@unique([workspaceId, id])`.
       - `ReturnItem` exposes `@@unique([workspaceId, id, orderItemId])` alongside `@@unique([workspaceId, id])`.
       - `RefundItem` carries `orderId` and enforces all three composite FKs in PostgreSQL (`ON DELETE RESTRICT`):
         - `[workspaceId, orderId, refundTransactionId] -> RefundTransaction(workspaceId, orderId, id)` (same `workspaceId` and same `orderId`)
         - `[workspaceId, orderId, orderItemId] -> OrderItem(workspaceId, orderId, id)` (same `workspaceId` and same `orderId` as `RefundTransaction`)
         - Nullable `[workspaceId, returnItemId, orderItemId] -> ReturnItem(workspaceId, id, orderItemId)` (PostgreSQL `MATCH SIMPLE`: `returnItemId IS NULL` is valid; when non-null, proves `ReturnItem` belongs to the exact same `workspaceId` and `orderItemId`).
- **`RefundItem.quantity` Semantics & Validation Rules:**
  - `RefundItem.quantity` (`Int`, `CHECK (quantity > 0)`) represents the number of order units to which that refund allocation applies (covered-unit scope, **not** a second monetary-capacity ledger). It is **immutable** after insertion.
  - Multiple partial monetary refunds against the same eligible units remain valid: services MUST **never** sum `RefundItem.quantity` across separate `RefundTransaction`s to reject a legitimate partial monetary refund. Monetary item and order ceilings (§6.2) are the authoritative capacity controls.
  - **Validation by Scenario:**
    1. *Cancelled order quantities:* `eligibleQty(oi) = oi.quantity - oi.cancelledQty`. If `eligibleQty(oi) <= 0`, `itemRefundableCeiling(oi) = 0.00` and refund creation fails (`409`). Otherwise `1 <= quantity <= eligibleQty(oi)`.
    2. *Partially fulfilled orders:* `eligibleQty(oi) = oi.quantity - oi.cancelledQty` (unshipped/pending units are eligible under §6.1 monetary ceilings).
    3. *Partial monetary refunds:* `1 <= quantity <= eligibleQty(oi)`, with `amount` bounded by remaining item monetary capacity.
    4. *Multiple refund transactions for one `OrderItem`:* Each transaction validates `1 <= quantity <= eligibleQty(oi)` independently; capacity is checked solely against remaining monetary ceilings.
    5. *Refunds without physical returns (`returnItemId IS NULL`):* Valid whenever `1 <= quantity <= eligibleQty(oi)` and monetary ceilings hold; a refund is never forced to wait for physical return receipt or QC completion unless an explicit documented rule requires it.
    6. *Refunds linked to a `ReturnItem` (`returnItemId IS NOT NULL`):* Must satisfy `1 <= quantity <= MIN(eligibleQty(oi), returnItem.expectedQty)` and matching `(workspaceId, orderItemId)`, without requiring physical receipt or QC completion.
  - Duplicate `idempotencyKey` replays; duplicate `recoveryReference` with different key rejects `409`; `AuditLog` (`REFUND_RECOVERY_RECORDED`) preserves original `RefundItem.amount` immutable.
- **Dual Partial Unique Indexes on `RefundItem`:** `(workspaceId, refundTransactionId, orderItemId, returnItemId) WHERE returnItemId IS NOT NULL` and `(workspaceId, refundTransactionId, orderItemId) WHERE returnItemId IS NULL`.

---

## 7. State Transition Matrices (`APPROVED DESIGN`)

- **`ReturnRequest`:** `REQUESTED -> APPROVED | REJECTED | CANCELLED`; `APPROVED -> PICKUP_PENDING | IN_TRANSIT | RECEIVED | CANCELLED | CLOSED_UNRECEIVED`; `PICKUP_PENDING -> IN_TRANSIT | RECEIVED | CANCELLED`; `IN_TRANSIT -> RECEIVED | CLOSED_UNRECEIVED`; `RECEIVED -> QC_IN_PROGRESS | QC_COMPLETED`; `QC_IN_PROGRESS -> QC_COMPLETED | RECEIVED`; `QC_COMPLETED -> CLOSED`. `CLOSED` never implies `RefundTransaction.COMPLETED`.
- **`ReturnShipment`:** `PENDING -> IN_TRANSIT | DELIVERED | CANCELLED`; `IN_TRANSIT -> DELIVERED | LOST`; `DELIVERED | LOST | CANCELLED` (terminal).
- **`ReturnShipmentItem` (derived):** `AWAITING_RECEIPT` → `PARTIALLY_RECEIVED` → `RECEIVED | SHORT_CLOSED`.
- **`ReturnInspection`:** `ACTIVE -> REVERSED` (terminal).
- **`RefundTransaction`:** `REQUESTED -> APPROVED | REJECTED`; `APPROVED -> PENDING | INITIATED`; `PENDING -> INITIATED | FAILED`; `INITIATED -> COMPLETED | FAILED`; `FAILED -> PENDING` *(locked capacity revalidation)*; `COMPLETED -> REVERSED` *(only when `disputeStatus = FULLY_RECOVERED` and `recoveredAmount === totalRefundAmount`)*.
- **`RefundTransaction.disputeStatus`:** `NONE -> DISPUTED | PARTIALLY_RECOVERED | FULLY_RECOVERED`; `DISPUTED -> PARTIALLY_RECOVERED | FULLY_RECOVERED`; `PARTIALLY_RECOVERED -> PARTIALLY_RECOVERED | FULLY_RECOVERED` (allowed only while `status = COMPLETED`, transitioning `status -> REVERSED` at `FULLY_RECOVERED`).

---

## 8. Global Lock Hierarchy & Compatibility Proof (`APPROVED DESIGN`)

### 8.1 Extended Lock Order (Frozen Phase 3.1J Base Unchanged)
`InventoryBalance -> Order -> InventoryShortage -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> ReturnShipment -> ReturnShipmentItem -> ReturnInspection -> ReturnInspectionMovement -> ReturnInspectionDispatchAllocation -> RefundTransaction -> RefundItem -> AuditLog`

### 8.2 Per-Operation Lock Sequences (Ascending Subsequences of §8.1)

| Operation | Exact Ordered Locks Acquired | Skipped Classes |
|---|---|---|
| `createReturnRequest` (CIR) | `Order -> OrderItem -> Shipment -> ShipmentItem -> ReturnRequest -> ReturnItem -> AuditLog` | `InventoryBalance`, `InventoryShortage`, `InventoryReservation`, `ShipmentDispatchItem`, `ReturnShipment*`, `ReturnInspection*`, `Refund*` |
| `createReturnFromRto` | `Order -> OrderItem -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> AuditLog` | `InventoryBalance`, `InventoryShortage`, `InventoryReservation`, `ReturnShipment*`, `ReturnInspection*`, `Refund*` |
| `correctDeliveryConfirmed` *(to `RTO_INITIATED`)* | `Order -> OrderItem -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> AuditLog` | `InventoryBalance`, `InventoryShortage`, `InventoryReservation`, `ReturnShipment*`, `ReturnInspection*`, `Refund*` |
| Standard delivery/RTO transitions (8 other callers) | `Shipment -> ShipmentItem -> ShipmentDispatchItem -> AuditLog` | `InventoryBalance`, `Order`, `InventoryShortage`, `OrderItem`, `InventoryReservation`, `Return*`, `Refund*` |
| `cancelReturnRequest` / `rejectReturnRequest` | `Order -> OrderItem -> ReturnRequest -> ReturnItem -> AuditLog` | `InventoryBalance`, `InventoryShortage`, `InventoryReservation`, `Shipment*`, `ReturnShipment*`, `ReturnInspection*`, `Refund*` |
| `recordReturnReceipt` / `closeShortReceipt` | `ReturnRequest (id ASC) -> ReturnItem (id ASC) -> ReturnShipment (id ASC) -> ReturnShipmentItem (id ASC) -> AuditLog` | `InventoryBalance`, `Order*`, `Shipment*`, `ReturnInspection*`, `Refund*` |
| `recordReturnInspection` / `reverseReturnInspection` | `InventoryBalance -> Order -> OrderItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem -> ReturnInspection -> ReturnInspectionMovement -> ReturnInspectionDispatchAllocation -> AuditLog` | `InventoryShortage`, `InventoryReservation`, `Shipment`, `ShipmentItem`, `ReturnShipment*`, `Refund*` |
| `reverseShipmentDispatch` *(guarded)* | `InventoryBalance -> Order -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnInspectionDispatchAllocation -> AuditLog` | `InventoryShortage`, `ReturnRequest`, `ReturnItem`, `ReturnShipment*`, `ReturnInspection`, `ReturnInspectionMovement`, `Refund*` |
| `recordRefundTransaction` / `updateRefundStatus` (`FAILED -> PENDING` & lifecycle) / `recordRefundRecovery` | `Order -> OrderItem (id ASC) -> ReturnRequest? -> ReturnItem? -> RefundTransaction -> RefundItem (id ASC) -> AuditLog` | `InventoryBalance`, `InventoryShortage`, `InventoryReservation`, `Shipment*`, `ReturnShipment*`, `ReturnInspection*` |

---

## 9. Approved Data Model (10 Entities + `OrderItem` Key Extension, Composite Workspace/Order FKs, `onDelete: Restrict`)

- *Existing Model Key Extension (`OrderItem`):* Add `@@unique([workspaceId, orderId, id])` alongside existing `@@unique([workspaceId, id])` to enforce same-order identity at the database level for `RefundItem`.

1. **`ReturnRequest`**: `[workspaceId, id]`, `[workspaceId, returnNumber]`, `idempotencyKey @unique`, partial unique `(workspaceId, marketplaceAccountId, externalReturnId)`.
2. **`ReturnItem`**: `[workspaceId, id]`, `[workspaceId, id, orderItemId]`, `[workspaceId, returnRequestId, orderItemId]`, partial unique `(workspaceId, sourceDeliveryAuditLogId)`, `CHECK (expectedQty > 0 AND receivedQty >= 0 AND lostInTransitQty >= 0 AND shortReceivedQty >= 0 AND cancelledUnshippedQty >= 0 AND receivedQty + lostInTransitQty + shortReceivedQty + cancelledUnshippedQty <= expectedQty AND restockedQty + damagedQty + rejectedQty + scrappedQty <= receivedQty)`.
3. **`ReturnShipment`**: `[workspaceId, id]`.
4. **`ReturnShipmentItem`**: `[workspaceId, returnShipmentId, returnItemId]`, `CHECK (expectedQty > 0 AND shippedQty >= 0 AND shippedQty <= expectedQty AND receivedQty >= 0 AND receivedQty <= shippedQty AND shortReceivedQty >= 0 AND shortReceivedQty <= shippedQty - receivedQty)`.
5. **`ReturnInspection`**: `[workspaceId, id]`, `idempotencyKey @unique`, `rejectedCustodyStatus?`, `CHECK (inspectedQty > 0)`.
6. **`ReturnInspectionMovement`**: `[workspaceId, id, movementRole]`, `@@unique([workspaceId, inventoryMovementId])`, partial unique `(workspaceId, reversedOriginalLinkId) WHERE reversedOriginalLinkId IS NOT NULL`, role-qualified composite FK + `CHECK` + `ReturnInspectionMovement_integrity_trg`.
7. **`ReturnInspectionDispatchAllocation`**: `[workspaceId, returnInspectionId, allocationSeq]`, composite FK to `ShipmentDispatchItem`, `CHECK (allocatedQty > 0)`.
8. **`QCEvidence`**: `[workspaceId, id]`.
9. **`RefundTransaction`**: `[workspaceId, id]`, `[workspaceId, orderId, id]`, `[workspaceId, orderId] -> Order(workspaceId, id)` (`onDelete: Restrict`), `idempotencyKey @unique`, `disputeStatus` (`NONE | DISPUTED | PARTIALLY_RECOVERED | FULLY_RECOVERED`), `disputedAmount Decimal(12,2) @default(0)`, `permittedHeaderAdjustmentAmount Decimal(12,2) @default(0)`, `recoveredHeaderAdjustmentAmount Decimal(12,2) @default(0)`, `recoveredAmount Decimal(12,2) @default(0)`, `headerAdjustmentReason?`, partial unique `(workspaceId, marketplaceAccountId, externalRefundId)`, `CHECK (totalRefundAmount > 0 AND permittedHeaderAdjustmentAmount >= 0 AND recoveredHeaderAdjustmentAmount >= 0 AND recoveredHeaderAdjustmentAmount <= permittedHeaderAdjustmentAmount AND recoveredAmount >= 0 AND recoveredAmount <= totalRefundAmount AND disputedAmount >= 0 AND disputedAmount <= totalRefundAmount - recoveredAmount)`, `CHECK` enforcing valid `(status, disputeStatus, recoveredAmount, disputedAmount)` combinations per §6.3, plus `DEFERRABLE INITIALLY DEFERRED` constraint trigger `RefundTransaction_recovery_reconcile_trg` enforcing both `totalRefundAmount` and `recoveredAmount` cross-row reconciliation across `RefundTransaction` & `RefundItem`.
10. **`RefundItem`**: `[workspaceId, id]`, `orderId String`, `quantity Int`, `amount Decimal(12,2)`, `recoveredAmount Decimal(12,2) @default(0)`, composite workspace/order FKs (`onDelete: Restrict`): `[workspaceId, orderId, refundTransactionId] -> RefundTransaction(workspaceId, orderId, id)`, `[workspaceId, orderId, orderItemId] -> OrderItem(workspaceId, orderId, id)`, and nullable `[workspaceId, returnItemId, orderItemId] -> ReturnItem(workspaceId, id, orderItemId)` (PostgreSQL `MATCH SIMPLE`: valid when `returnItemId IS NULL`; enforces matching `workspaceId` & `orderItemId` when non-null), dual partial unique indexes on `returnItemId IS NOT NULL` / `IS NULL`, `CHECK (quantity > 0 AND amount > 0 AND recoveredAmount >= 0 AND recoveredAmount <= amount)`, plus `BEFORE UPDATE OR DELETE` trigger `RefundItem_identity_immutable_trg` prohibiting all `DELETE`s (even when `recoveredAmount = 0`) and restricting post-insert mutability strictly to `recoveredAmount` (rejecting any `UPDATE` to `id`, `workspaceId`, `orderId`, `refundTransactionId`, `orderItemId`, `returnItemId`, `quantity`, `amount`, or `createdAt`).

---

## 10. Approved Product Owner Decisions (`APPROVED & FROZEN`)

| ID | Topic | Approved Decision | Historical Alternatives Preserved | Status |
|---|---|---|---|---|
| **D3.5-1** | `REPAIR` & `QUARANTINE` inventory mapping | **Option A:** `ON_HAND +q` & `DAMAGED +q` (`RETURN_DAMAGED`), resolved via `DAMAGE_CORRECTION`/`DAMAGE_WRITEOFF`. | Option B: `0` ledger movement until secondary QC (uncounted physical stock). | **APPROVED** |
| **D3.5-2** | `SCRAP` accounting | **Option A:** Auditable `RETURN_DAMAGED` `+q` + `DAMAGE_WRITEOFF` `-q` in same tx (net `0`; irreversible). | Option B: `0` ledger movement (no custody/disposal trail). | **APPROVED** |
| **D3.5-3** | `QCEvidence` storage | **Option A:** Private `oms-qc-evidence` Supabase Storage bucket + signed URLs (5 MB, MIME & file-signature check). | Option B: Metadata/URL-only in Phase 3.5. | **APPROVED** |
| **D3.5-4** | Refunds route | **Option A:** Dedicated `/returns/refunds` + links on `/returns/[returnId]` & `/orders/[orderId]`. | Option B: Tab inside `/returns` only. | **APPROVED** |
| **D3.5-5** | RTO-to-ReturnRequest creation | **Option A:** Explicit `createReturnFromRto` leaving `recordRtoReceived` unchanged. | Option B: Auto-create inside `recordRtoReceived`. | **APPROVED** |
| **D3.5-6** | Disjoint CIR/RTO pools & `correctDeliveryConfirmed` guard | **Option A:** Disjoint pools + `Order -> OrderItem` lock & `409` guard on `correctDeliveryConfirmed`. | Option B: Combined pool (ambiguous RTO vs CIR). | **APPROVED** |
| **D3.5-7** | Parcel-to-item tracking & direct receipt | **Option A:** Mandatory `ReturnShipment` + `ReturnShipmentItem` (`DIRECT_HANDOFF` for walk-ins). | Option B: Parcel headers only. | **APPROVED** |
| **D3.5-8** | COD refund ceiling | **Option A:** Hard-cap `MIN(activeOrderCeiling, Order.codCollectedAmount)` (`0` if `UNVERIFIED`). | Option B: Allow `totalAmount` on `PARTIALLY_COLLECTED`. | **APPROVED** |
| **D3.5-9** | Movement reversal provenance | **Option A:** `ReturnInspectionMovement` with role-qualified composite FK + immutable provenance + trigger. | Option B: JSON array on `ReturnInspection`. | **APPROVED** |
| **D3.5-10** | Prepaid refund ceiling without gateway `capturedAmount` | **Option A:** Manual prepaid orders without verified capture evidence fail closed (`409`); marketplace prepaid refunds require verified contractual evidence and use `activeOrderCeiling`. Do not invent a captured amount or add an unverified gateway field. | Option B: Add `prepaidCapturedAmount` column on `Order`. | **APPROVED** |

---

## 11. Implementation Roadmap & Mandatory Acceptance Matrix (`FROZEN`)

1. **Batch 1 — Schema, Constraints, Triggers & Ledger Helpers:** 10 tables + `OrderItem` order-identity unique key, SQL `CHECK`s, role-qualified & order-scoped composite FKs, `ReturnInspectionMovement_integrity_trg`, `RefundTransaction_recovery_reconcile_trg` (`DEFERRABLE INITIALLY DEFERRED`), `RefundItem_identity_immutable_trg`, dual partial unique indexes, `inventory-ledger.service.ts` helpers.
2. **Batch 2 — Return Intake, Parcel Allocation, Receipt & Delivery-Lock Alignment:** `return.service.ts` + restructured `executeDeliveryTransition` (`Order -> OrderItem` lock & `correctDeliveryConfirmed` guard).
3. **Batch 3 — QC Inspection, Fungible Reversal, Dispatch Guard & Refunds:** `qc-inspection.service.ts` + `reverseShipmentDispatch` capacity guard + `refund.service.ts`.
4. **Batch 4 — Seller UI & Navigation Wiring:** `/returns`, `/returns/[returnId]`, `/returns/qc`, `/returns/refunds`, `/returns/rto` & `/orders/[orderId]` links.
5. **Batch 5 — Final Consolidated Closure:** Full unit + live PG concurrency suite (`0` residual rows), security audit, Seller E2E.

### Mandatory Acceptance Test Matrix (`Live PostgreSQL` Required Where Indicated)
1. **Fungible Baseline & Replenishment Trap (`Live PostgreSQL`):** Surplus `10` + Inspection `2` (`after=12`) → consume `2` (`10`) → unrelated receipt `+5` (`15`) → `reverseReturnInspection` MUST reject `409 INSPECTION_REVERSAL_STOCK_CONSUMED`; also test partial consumption (`12 -> 11`) and missing/inconsistent ledger fail-closed.
2. **Reversal vs Reservation, Dispatch & Write-off (`Live PostgreSQL`):** Concurrent `reverseReturnInspection` racing `ORDER_RESERVE`, `SHIPMENT_DISPATCH`, `DAMAGE_CORRECTION`, and `DAMAGE_WRITEOFF` (must serialize on `InventoryBalance` and reject `409` once consumed/reserved/written-off).
3. **Delivery-Event Lock Ordering & CIR/RTO Concurrency (`Live PostgreSQL`):** Concurrent `createReturnRequest` (CIR), `correctDeliveryConfirmed` (to `RTO_INITIATED`) across different `ShipmentItem`s of one `OrderItem`, and `recordRtoReceived` (must serialize on `Order -> OrderItem` with zero deadlocks; duplicate `RTO_RECEIVED` cannot increment `rtoReceivedQty` twice).
4. **Exact Original/Reversal Movement Linkage (`Live PostgreSQL`):** Verify `REVERSAL.reversedOriginalMovementId === ORIGINAL.inventoryMovementId` and `qtyDelta` inversion.
5. **Invalid Movement Provenance & Append-Only Enforcement (`Live PostgreSQL`):** DB FK/CHECK/trigger rejects `REVERSAL -> REVERSAL`, `ORIGINAL -> ORIGINAL`, mismatched `InventoryMovement`, cross-inspection link, wrong `qtyDelta`, duplicate reversal, and `UPDATE`/`DELETE`.
6. **Refund Allocation & Rounding (`Unit` + `Live PostgreSQL`):** Verify worked example (`953.33 + 612.45 = 1565.78`) with cancellations and largest-remainder paise tie-breaking (`OrderItem.id ASC`).
7. **Order-Level Adjustment Reconciliation (`Unit`):** Verify `SUM(itemRefundableCeiling) === activeLineSum + activeSharedAdjustment` without double-counting line discounts/taxes.
8. **Concurrent Partial Refunds, `FAILED -> PENDING` Per-Item & Aggregate Retries (`Live PostgreSQL`):** Parallel `recordRefundTransaction` and `FAILED -> PENDING` retry calls serialize on `Order -> OrderItem`; `FAILED` releases capacity; retrying `FAILED -> PENDING` is rejected `409 REFUND_CAPACITY_EXCEEDED` (leaving `status = FAILED`) when another refund consumed that item's remaining ceiling even when aggregate order capacity remains available, succeeds when both item-level and aggregate ceilings pass, and idempotent retries never duplicate commitments.
9. **`disputedAmount` Boundaries, Dispute Without Recovery & Invalid Combinations (`Live PostgreSQL`):** `disputedAmount` at valid boundaries succeeds while zero (`DISPUTED`), negative, or `> totalRefundAmount - recoveredAmount` is rejected; dispute without verified recovery and partial dispute resolution/reduction without verified recovery restore `0.00` capacity; PostgreSQL `CHECK` and service reject invalid `(status, disputeStatus, recoveredAmount, disputedAmount)` combinations.
10. **Per-Item & Header Partial/Full Recovery, `RefundItem` Immutability/No-Delete & Deferred Reconciliation (`Live PostgreSQL`):** Valid atomic allocation and recovery transactions update `RefundItem.recoveredAmount`, `RefundTransaction.recoveredHeaderAdjustmentAmount`, `recoveredAmount`, and `disputedAmount` consistently and satisfy both `totalRefundAmount` and `recoveredAmount` reconciliation at commit without failing on intermediate steps; concurrent child allocations under one `RefundTransaction`, concurrent recovery updates against one parent, and parent updates racing with child inserts serialize cleanly via `RefundTransaction_recovery_reconcile_trg` with zero deadlocks or lock-order inversions; invalid direct database writes (bypassing service validation) and excessive recovery updates are rejected and rolled back at `COMMIT`; `RefundItem_identity_immutable_trg` rejects updating `RefundItem.orderId`, `quantity`, or `amount`, rejects deleting any `RefundItem` (including `recoveredAmount = 0`), blocks delete-and-recreate bypasses under another `RefundTransaction`, and rejects same-workspace `refundTransactionId` and cross-workspace `workspaceId` reassignment while leaving both parent transactions and their totals unchanged; full recovery transitions `FULLY_RECOVERED` + `REVERSED`.
11. **`RefundItem` & `RefundTransaction` Composite Order/Workspace Foreign Keys (`Live PostgreSQL`):** Valid same-order/same-workspace `RefundTransaction`, `OrderItem`, and `ReturnItem` references succeed; `returnItemId = NULL` is accepted when `RefundTransaction` and `OrderItem` belong to the same order and workspace; same-workspace cross-order `OrderItem`/`RefundTransaction` mismatches, mismatched `ReturnItem`/`OrderItem` references, cross-workspace references (`RefundTransaction`, `OrderItem`, `ReturnItem`), and nonexistent parent references are all rejected by PostgreSQL composite FKs (`ON DELETE RESTRICT`).
12. **Duplicate, Mismatched & Over-Recovery Rejection & Total Reconciliation (`Unit` + `Live PostgreSQL`):** Duplicate `idempotencyKey` replays; duplicate `recoveryReference`, allocation exceeding one item's outstanding `amount - recoveredAmount`, or `SUM(allocations) != recoveryAmount` rejects `409`; enforces `totalRefundAmount = SUM(RefundItem.amount) + permittedHeaderAdjustmentAmount` at `COMMIT` via `RefundTransaction_recovery_reconcile_trg` and dual partial unique indexes.
13. **Multi-Item Parcel Lock Ordering (`Live PostgreSQL`):** Concurrent receipts across multiple parcels (`ReturnRequest -> ReturnItem (ASC) -> ReturnShipment -> ReturnShipmentItem (ASC)`) with zero deadlocks.
14. **Concurrent Parcel Receipts & Short/Lost Closure (`Live PostgreSQL`):** `LOST` affects only `shippedUnreceivedQty` (never unshipped units); `closeShortReceipt` vs concurrent receipt serializes; `DELIVERED` leaves `receivedQty` unchanged; `ReturnItem.receivedQty === SUM(ReturnShipmentItem.receivedQty)`.
15. **Tenant Isolation & Audit/Idempotency (`Live PostgreSQL`):** Cross-workspace access rejected; `AuditLog` + `idempotencyKey` verified; `0` residual rows.
