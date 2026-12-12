# OMS — Phase 3.1 / 3.1A–3.1J: Market Research & Final Domain Specification

> **Document Version**: **Phase 3.1J** *(Controlled Clarification: Global Transaction Locking & Readiness-Aware Status Projection from **Phase 3.1I**)*
> **Document Status**: Controlled Specification Clarification (Reconciles Batch 3–5 Global Lock Ordering & §7.6 Readiness Projection Fallback; Preserves Frozen Domain Model & Prior PO Decisions; Not Implementation Authorization)
> **Target Product**: Multi-Tenant E-Commerce Order Management System (OMS) SaaS for Indian Sellers
> **Initial Target Marketplaces**: Amazon India, Flipkart, Meesho
> **Initial Target Geography**: Surat & Gujarat, India (engineered for pan-India scale)
> **Baseline Master Context**: `PROJECT_MASTER_CONTEXT.md` v2.5.2 (Historical Initial Baseline; Last Updated: 2026-11-05)
> **Last Updated**: `2026-12-01`

---

## Classification Legend

Every claim, API capability, and architectural decision in this specification is labeled:
- **VERIFIED**: Directly supported by inspected repository files or reliable official documentation.
- **INDUSTRY PATTERN**: Commonly used by established Indian and global OMS platforms.
- **PROPOSED**: Recommended design for our OMS based on evidence and current architecture.
- **UNVERIFIED**: Requires further technical, legal, or marketplace-partner confirmation.

---

## 1. Revision History & Approved Product-Owner Decisions

### 1.1 Approved Product-Owner Decisions (APPROVED)
| # | Decision | Approved Choice | Status |
|---|---|---|---|
| 1 | **First Live Integration** | **Flipkart Seller API v3.0** first; initiate **Amazon SP-API** Restricted Role / DPP approval in parallel. | **APPROVED** |
| 2 | **Meesho Interim Workflow** | **Manual CSV/XLSX import/export** for orders and settlements while official third-party API access remains unverified. | **APPROVED** |
| 3 | **Background Jobs** | **PostgreSQL-backed `MarketplaceSyncJob`** (`FOR UPDATE SKIP LOCKED`, lease-expiry fencing, secured cron); defer `apps/worker`, Redis, and BullMQ until workload requires them. | **APPROVED** |
| 4 | **Package Entity** | **No separate `Package` entity in MVP**; store parcel dimensions, weight, AWB, and tracking on `Shipment`. | **APPROVED** |

### 1.2 Revision History
- **2026-12-01 (Phase 3.1 – 3.1G)**: Market research (Wisdom OMS, OMSGuru, Unicommerce, EasyEcom), official API feasibility, 26-entity domain model, composite tenant FKs, atomic inventory/reservation/shortage rules, quantity-level fulfilment, `ShipmentDispatchItem`, `ReturnInspection`, webhook dedup, `leaseGeneration` fencing, and SNS/SQS separation.
- **2026-12-01 (Phase 3.1H)**: Final consistency corrections (preserving **26 business entities**):
  - **Corrections A–G & Opening Stock**: Multi-source `ReturnInspection.costAllocationsJson`, signed per-dispatch handover, 8-transition delivery contract, single authoritative Prisma `AuditLog.idempotencyKey @unique`, immutable `REVERSAL` `reservationAllocationsJson`, and zero-initialized `InventoryBalance` + `OPENING_STOCK` / `DAMAGED` sub-bucket `InventoryMovement` reconciliation.
  - **Final Dispatch Attribution & Status Precedence Corrections (3.1H Closure)**:
    - **Per-Dispatch Delivery Outcome Attribution (§7.2, §7.4, §16)**: Attributed `deliveredQty(d)`, `deliveryFailedQty(d)`, `rtoInitiatedQty(d)`, `rtoReceivedQty(d)`, and `inTransitQty(d)` to exact `ShipmentDispatchItem` (`entryType = DISPATCH`) rows via append-only `AuditLog` events, reconciled to `ShipmentItem` aggregate counters, updated `maxReversible(d)` to use per-dispatch quantities exclusively, added fail-closed ambiguous-attribution handling, and added a two-dispatch worked example.
    - **Deterministic `Shipment.internalStatus` Precedence (§7.6)**: Fixed Priority 11 (`DELIVERY_FAILED_AWAITING_RETRY` now requires `SUM(inTransitQty) == 0`) and made Priorities 1–14 mutually exhaustive across all valid quantity states without adding new status enums, with all 5 required worked examples.
  - **Final Carrier-Custody Consistency Correction (3.1H Custody Closure)**:
    - **Per-Dispatch Carrier Custody (`carrierInTransitQty(d)`) (§7.1, §7.2, §7.4, §7.6, §16)**: Distinguished `sellerCustodyQty(d)` from `carrierInTransitQty(d) = effectiveHandedOver(d) - deliveredQty(d) - deliveryFailedQty(d) - rtoInitiatedQty(d)`, gated `IN_TRANSIT` `DELIVERY_CONFIRMED`, `DELIVERY_FAILED`, and `RTO_INITIATED` strictly against `carrierInTransitQty(d)` (instead of raw `inTransitQty(d)`), blocked handover returns/corrections below recorded outcomes (`HANDOVER_CONFLICT_REVIEW_REQUIRED`), tightened `ShipmentItem` `CHECK` (`deliveredQty + deliveryFailedQty + rtoInitiatedQty <= handedOverQty`), and added all 6 worked custody scenarios.
  - **Final Delivery-Correction Idempotency & Cumulative-Cap Fix (3.1H Correction Closure)**:
    - **Cumulative `DELIVERY_CORRECTED` Cap & Lock Order (§7.2, §7.4, §16, §19)**: Defined `previouslyCorrectedQty(targetAuditLogId)` and `remainingCorrectableQty(targetAuditLogId) = originalDeliveryQty(targetAuditLogId) - previouslyCorrectedQty(targetAuditLogId)`, enforced `0 < q <= remainingCorrectableQty(targetAuditLogId)` under deterministic `FOR UPDATE` locking (`ShipmentItem` -> `ShipmentDispatchItem` -> target `DELIVERY_CONFIRMED` `AuditLog`), mandated explicit `correctionDestination` (`CARRIER_IN_TRANSIT | RTO_INITIATED`), preserved idempotent retry semantics via unique `AuditLog.idempotencyKey`, and added all 4 required correction examples.
- **2026-12-01 (Phase 3.1I — Controlled F.8 Revision)**:
  - **Revision Reason**: Product Owner-approved controlled F.8 shipment-readiness specification addition (`2026-12-01`).
  - **Scope**: Added dedicated persisted, versioned shipment-readiness conceptual fields on `Shipment` (`readinessVersion`, `readyVersion`, `readyAt`), explicit `markShipmentReadyToDispatch` approval semantics, atomic readiness invalidation and full pre-handover reversal integration, first-dispatch vs subsequent-partial-dispatch integration in §7.4, deterministic `PACKED` vs `READY_TO_DISPATCH` cached-projection alignment in §7.6 Priority 4, strict `AuditLog` attribution boundary (no duplicate `readyByUserId`, no `AuditLog`-as-state), Shipment-first + Batch 3 reconciled locking constraint, future migration/backfill specification, and 17 mandatory verification scenarios (§7.0, §7.3, §7.4, §7.6, §16, §17, §19).
  - **Preservation Boundary**: The underlying frozen Phase 3.1 domain specification (all 26 entities, inventory/reservation/shortage rules, delivery custody and 8-transition outcome contract, immutable ledger/dispatch history, tenant isolation, and prior PO decisions) is otherwise preserved completely unchanged.
- **2026-12-01 (Phase 3.1J — Controlled Clarification, Current)**:
  - **Revision Reason**: Post-3.1I technical review clarification resolving two specification issues without changing the frozen domain model: (A) cross-batch lock ordering across Batch 3–5 including implicit `UPDATE Shipment.internalStatus` and foreign-key locks, and (B) §7.6 readiness projection behavior across all states when persisted readiness is absent or invalidated.
  - **Scope**: Reconciled §7.0, §7.4 (Transitions #2–#8), and §16 under a single global Batch 3–5 lock-order policy (`InventoryBalance -> Order -> InventoryShortage -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> AuditLog`), documented implicit vs explicit PostgreSQL lock behavior and the mandatory caveat that lock order is an implementation constraint requiring real PostgreSQL concurrency verification across 6 scenario classes rather than proof of deadlock freedom, clarified §7.6 so invalidated/absent readiness always evaluates actual `ShipmentItem` quantities under Priorities 1–14 with six pre-dispatch/readiness fallback examples, and updated §17 and §19 readiness status.
  - **Preservation Boundary**: Zero changes to the 26 entities, frozen field contracts, F.8 versioned readiness design, FIFO/reservation/shortage rules, custody/8-transition math, or tenant isolation guarantees.

---

## 2. Verified Current Project Baseline

Inspected directly from `PROJECT_MASTER_CONTEXT.md` (confirmed **v2.5.2**, 2026-11-05), `packages/database/prisma/schema.prisma`, `packages/database/prisma/migrations/`, `apps/web/src/`, and `packages/shared/src/`.

| Area | Inspected Files | Actual Status | Notes |
|---|---|---|---|
| **Auth & Session** | `apps/web/src/actions/auth.ts`, `lib/auth/*`, `proxy.ts` | **Implemented** | Supabase Auth (`@supabase/ssr`), rolling 7-day HMAC-SHA256 inactivity cookie, atomic `AuthRateLimit`, `AuditLog`. |
| **Account & Business Profile** | `apps/web/src/actions/account.ts`, `business.ts`, `settings/account`, `settings/business` | **Implemented** | Strict server-side `session.workspace.id` / `session.user.id` scoping, Formik + Yup, GSTIN/pincode validation. |
| **Database Schema & Migrations** | `packages/database/prisma/schema.prisma`, 2 migrations (`20261103000000`, `20261103000001`) | **Auth/Tenancy Only** | Only `User`, `Workspace`, `AuditLog`, `AuthRateLimit` exist. Zero OMS business tables exist. `AuditLog` does **not** yet have `idempotencyKey` or `(workspaceId, resource, resourceId)` index. |
| **Business Modules** | `/`, `/orders/*`, `/products/*`, `/inventory/*`, `/fulfilment/*`, `/returns/*`, `/finance/*`, `/reports/*`, `/integrations/*`, `/notifications` | **UI-Only** | Static `ModulePlaceholderState` or empty client state (`useState([])`). No business DB queries, server actions, or adapters. |
| **Admin & Billing** | `/admin/*`, `/settings/billing/*` | **Guard Only** | `/admin/layout.tsx` enforces `requirePlatformAdmin()`, but data views and billing are UI shells. |
| **Worker (`apps/worker`)** | `apps/worker/` | **Absent** | Empty directory. |

---

## 3. Locked Product Scope & Exclusions

- **Initial Marketplaces (VERIFIED)**: Strictly **Amazon India**, **Flipkart**, and **Meesho**.
- **Roles (VERIFIED)**: Strictly `PLATFORM_ADMIN` and `BUSINESS_OWNER` (1:1 `Workspace.ownerId @unique`). No staff/employee sub-logins in MVP.
- **Warehouse Scope (VERIFIED)**: Strictly **one `Warehouse` per `Workspace`** in MVP (`Warehouse.workspaceId @unique`).
- **Explicitly Excluded from MVP**: Staff RBAC, multi-warehouse, PO/GRN/GatePass, full accounting/GL, GST return filing, manufacturing/BOM, virtual bundles/kitting, separate `Package` entity, `DeliveryAttempt` entity, microservices, mandatory Redis/BullMQ.

---

## 4. Competitor Benchmarks & Seller Workflows

- **Competitors (VERIFIED)**: Wisdom OMS (`https://wisdom.marothiatechs.com/oms/landing/landing-features`), OMSGuru (`https://www.omsguru.com/`), Unicommerce (`https://unicommerce.com/`), EasyEcom (`https://www.easyecom.io/`).
- **Seller Workflows**: Connections -> Catalog & Listing Mapping -> Orders & Shortages -> Fulfilment, Dispatch & Carrier Handover -> Returns, RTO & QC -> Settlements & Bank Reconciliation.

---

## 5. Inventory, Reservation & Shortage Model

### 5.1 Stored Fields, Opening Stock, Derived Formulas & `InventoryMovement` Reconciliation (PROPOSED)
`InventoryBalance` stores **four non-negative integer fields** (`>= 0` via `CHECK` constraints), and **every newly created `InventoryBalance` row starts with all four quantities at zero** (`onHandQty = 0, damagedQty = 0, reservedQty = 0, safetyStockQty = 0`):
- `onHandQty`: Total physical units in the warehouse (includes `damagedQty`).
- `damagedQty`: **Sub-bucket physically included within `onHandQty`** (`damagedQty <= onHandQty`).
- `reservedQty`: Units committed to unfulfilled `InventoryReservation`s.
- `safetyStockQty`: Units withheld from marketplace stock pushes.

$$\text{sellableQty} = \text{onHandQty} - \text{damagedQty}$$
$$\text{availableQty (Marketplace-Publishable)} = \max(0,\; \text{sellableQty} - \text{reservedQty} - \text{safetyStockQty})$$
$$\text{internalReservableQty} = \max(0,\; \text{sellableQty} - \text{reservedQty})$$

**Mandatory Movement-Ledger Rules**:
1. **Opening Stock**: Initial or imported stock must be introduced exclusively through append-only `InventoryMovement` rows using `sourceEventType = OPENING_STOCK` (e.g., `idempotencyKey = "mov:opening:{workspaceId}:{warehouseId}:{productVariantId}:{importBatchId}"`). Re-importing the same opening-stock event hits `idempotencyKey` and never adds stock twice.
2. **No Silent Direct Balance Mutations**: Every `OPENING_STOCK`, `STOCK_RECEIPT`, `MANUAL_ADJUSTMENT`, `ORDER_RESERVE`, `RESERVATION_RELEASE`, `SHIPMENT_DISPATCH`, `DISPATCH_REVERSAL`, `RETURN_RESTOCK`, `RETURN_DAMAGED`, `RETURN_INSPECTION_REVERSAL`, `DAMAGE_CORRECTION`, `DAMAGE_WRITEOFF`, and `SAFETY_STOCK_ADJUSTMENT` event must insert its `InventoryMovement` row(s) and update `InventoryBalance` in the **same** atomic `prisma.$transaction`. Failure of either rolls back both.
3. **Bucket Reconciliation Equations**: Each `InventoryMovement` affects **one** `stockBucket` (`ON_HAND | DAMAGED | RESERVED | SAFETY_STOCK`). Because `DAMAGED` is a sub-bucket inside `onHandQty`, **every `InventoryBalance` column reconciles independently to the sum of its own bucket's movements** (physical stock is NEVER `SUM(ON_HAND) + SUM(DAMAGED)`):
$$\text{onHandQty} = \sum_{\text{bucket}=\text{ON\_HAND}} \text{qtyDelta} \qquad \text{damagedQty} = \sum_{\text{bucket}=\text{DAMAGED}} \text{qtyDelta}$$
$$\text{reservedQty} = \sum_{\text{bucket}=\text{RESERVED}} \text{qtyDelta} \qquad \text{safetyStockQty} = \sum_{\text{bucket}=\text{SAFETY\_STOCK}} \text{qtyDelta}$$
4. **Ledger Reconciliation & Discrepancy Handling**: Reconciliation recalculates each bucket from its full `InventoryMovement` history, compares it to stored `InventoryBalance`, detects negative or mismatched totals, and reports discrepancies for investigation. **Never** silently rewrite or delete immutable `InventoryMovement` rows to force totals to match; any authorized correction appends a new compensating movement (`MANUAL_ADJUSTMENT` / `DAMAGE_CORRECTION`) with its own `sourceEventId` and `idempotencyKey`.

**Worked Movement Examples** *(starting from a newly created zero balance `onHand=0, damaged=0, reserved=0, safety=0`)*:
1. **Opening Stock Import (+10 good units, +2 safety buffer)**: Append `ON_HAND +10` (`sourceEventType = OPENING_STOCK`, `before=0, after=10`, key `mov:opening:...:batch1`) + `SAFETY_STOCK +2` (`SAFETY_STOCK_ADJUSTMENT`, `before=0, after=2`) -> `onHand=10, damaged=0, reserved=0, safety=2, sellable=10, available=8`.
2. **Normal Stock Receipt (+5 good units)**: Append `ON_HAND +5` -> `onHand=15, damaged=0, sellable=15`.
3. **Reservation (+4) & Dispatch (-4)**: Reserve appends `RESERVED +4` (`reserved=4`); Dispatch appends `RESERVED -4` + `ON_HAND -4` -> `onHand=11, reserved=0`.
4. **Pre-Handover Dispatch Reversal (+4)**: Append `RESERVED +4` + `ON_HAND +4` -> `onHand=15, reserved=4`.
5. **Return Restock (+2 good units)**: Append `ON_HAND +2` -> `onHand=17, damaged=0, sellable=17`.
6. **Return Marked Damaged (+1 newly arrived damaged unit)**: Append **both** `ON_HAND +1` AND `DAMAGED +1` -> `onHand=18, damaged=1, sellable=17` (physical count rises by 1, sellable unchanged!).
7. **Existing Shelf Stock Damaged Correction (1 good shelf unit becomes damaged)**: Append **only** `DAMAGED +1` -> `onHand=18, damaged=2, sellable=16` (physical count unchanged, sellable drops by 1!).

### 5.2 `InventoryReservation`, `InventoryShortage` & Append-Only Movements (PROPOSED — `MVP REQUIRED`)
- `InventoryReservation`: `reservedQty > 0`, `releasedQty >= 0`, `consumedQty >= 0`, `releasedQty + consumedQty <= reservedQty`. Derived: `remainingReservedQty = reservedQty - releasedQty - consumedQty >= 0`.
  - Idempotency: `res:initial:{orderItemId}` | `res:shortage:{shortageId}:{resolutionSequence}`.
  - FIFO consumption (`ORDER BY createdAt ASC, id ASC`) and FIFO partial release (both write corresponding `RESERVED` `InventoryMovement` rows atomically).
- `InventoryShortage`: 1 mutable row per `OrderItem` (`@@unique([orderItemId])`, `idempotencyKey = "shortage:{orderItemId}"`), FIFO resolution (`ORDER BY detectedAt ASC, id ASC`).
- `InventoryMovement`: Append-only (`workspaceId`, `warehouseId`, `productVariantId`, `stockBucket`, `qtyDelta != 0`, `beforeQty`, `afterQty`, `sourceEventType`, `sourceEntityType`, `sourceEntityId`, `sourceEventId`, `idempotencyKey @unique`, `actorId?`).

---

## 6. Atomic Inventory Reservation Algorithm

1. Resolve `workspaceId` from `MarketplaceAccount`.
2. Upsert `Order` (`(marketplaceAccountId, externalOrderId)`) and `OrderItem` (`(orderId, externalLineKey)`). Skip if `res:initial:{orderItemId}` or `shortage:{orderItemId}` exists.
3. Sort distinct `productVariantId`s (`ORDER BY productVariantId ASC`) to prevent AB-BA deadlocks.
4. `BEGIN` (`READ COMMITTED`): Ensure `InventoryBalance` row exists (`INSERT ... ON CONFLICT DO NOTHING` initialized to `0, 0, 0, 0`) -> `SELECT ... FOR UPDATE` -> Reserve `MIN(requiredQty, internalReservableQty)` -> Write `InventoryReservation` + `InventoryMovement` (`RESERVED +toReserve`) + update `InventoryBalance.reservedQty` atomically -> Record `InventoryShortage` if `shortage > 0` -> `COMMIT`. Retry `40001`/`40P01` up to 3 times.

---

## 7. Fulfilment, Per-Dispatch Handover, Reversal Snapshots & Delivery Transitions

### 7.0 Versioned `Shipment` Readiness State, Lifecycle, Concurrency & Verification (PROPOSED — Phase 3.1I F.8 Revision; Clarified Phase 3.1J)

*(Added per Product Owner-approved controlled F.8 revision on `2026-12-01`. Defines conceptual domain and future implementation requirements only; does not modify existing Prisma schema/migrations or authorize implementation.)*

- **Conceptual `Shipment` Persistence Representation & Invariants**:
  Add three dedicated persisted fields to the conceptual `Shipment` model *(no boolean readiness flag and no duplicate actor-attribution field such as `readyByUserId`)*:

  | Conceptual Field | Type | Default | Semantics |
  |---|---|---|---|
  | `readinessVersion` | `Int` | `0` | Non-negative monotonic mutation counter incremented atomically on every actual invalidating fulfilment change |
  | `readyVersion` | `Int?` | `null` | `readinessVersion` snapshot approved by the most recent valid `markShipmentReadyToDispatch`; `null` when unready/invalidated |
  | `readyAt` | `DateTime?` | `null` | Approval timestamp recorded atomically with `readyVersion`; `null` when unready/invalidated |

  - **Authoritative Readiness Invariant**: A `Shipment` is ready if and only if:
    $$\text{readyAt} \neq \text{null} \;\land\; \text{readyVersion} = \text{readinessVersion}$$
  - **Atomic Invalidation Mutation**: Whenever readiness is invalidated:
    `readinessVersion += 1`, `readyVersion = null`, and `readyAt = null`.
  - **No-Op Preservation**: A no-op operation that changes zero relevant fulfilment state MUST NOT increment `readinessVersion` or clear valid readiness.

- **Explicit Readiness Approval (`markShipmentReadyToDispatch`)**:
  - Requires an authenticated, server-verified workspace actor (`TenantContext`) and locks `Shipment (id ASC)` before locking its relevant `ShipmentItem (id ASC)` rows (`FOR UPDATE`).
  - Validates existing frozen dispatch prerequisites (`SUM(allocatedQty) > SUM(cancelledQty)`, `SUM(dispatchedQty) == 0`, `SUM(packedQty) == SUM(allocatedQty - cancelledQty) > 0`, valid `ShipmentItem` quantity bounds).
  - Sets `readyVersion = readinessVersion` and `readyAt = approvalTimestamp`, writes the strict transactional `AuditLog` entry (capturing workspace, `actorId`, `resource = 'Shipment'`, `resourceId = shipment.id`), recomputes `Shipment.internalStatus` (§7.6 -> `READY_TO_DISPATCH`), and commits both readiness fields and `AuditLog` in the same `prisma.$transaction`.
  - **Metadata & `AuditLog` Isolation**: AWB creation/modification, label generation/modification, tracking updates, marketplace status changes, or shipping metadata NEVER establish readiness; `AuditLog` records historical audit evidence only and is NEVER the source of current readiness state (no `AuditLog` ordering/replay substitutes for `readinessVersion`/`readyVersion`/`readyAt`).

- **Readiness Invalidation Triggers & Unpack Boundary**:
  - Readiness MUST be invalidated atomically (`readinessVersion += 1, readyVersion = null, readyAt = null`) alongside every actual change to relevant: (1) packed quantities, (2) allocated quantities, (3) `ShipmentItem` composition (addition or removal), (4) cancellation quantities affecting shipment fulfilment, (5) any other direct or indirect operation that materially alters the shipment's approved fulfilment state, and (6) full pre-handover dispatch reversal returning `SUM(dispatchedQty) == 0`.
  - Operations limited solely to AWB creation/modification, label generation/modification, tracking metadata updates, ordinary audit events, or non-fulfilment shipping metadata do NOT invalidate readiness.
  - **No Invented Unpack Operation**: Preserve the approved F.6 `unpack_first` pre-dispatch cancellation boundary and PostgreSQL `CHECK (packedQty <= allocatedQty - cancelledQty)` — never silently decrement `packedQty` and never invent an unapproved unpack operation (fail closed when cancellation touches packed undispatched quantities without a separately approved audited unpack operation).

- **Concurrency, Global Batch 3–5 Lock Ordering & Implicit PostgreSQL Lock Alignment**:
  1. Always lock `Shipment` (`FOR UPDATE`, `id ASC`) before modifying any of its `ShipmentItem` rows (`id ASC`) or `ShipmentDispatchItem` rows (`id ASC`).
  2. `markShipmentReadyToDispatch`, `pack`, `allocate`, `cancel`, `§7.4` Transitions `#1–#8`, and `§7.3` pre-handover reversal all use strictly compatible subsets of one unified global lock order.
  3. First-dispatch readiness validation and counter/ledger mutations execute atomically while holding the required `FOR UPDATE` locks so a concurrent `markShipmentReadyToDispatch` and invalidating mutation can NEVER leave a stale approval capable of authorizing dispatch.
  4. `readinessVersion` increment, `readyVersion`/`readyAt` clearing, underlying fulfilment changes, `Shipment.internalStatus` recomputation, and strict `AuditLog` write occur in one atomic transaction.
  5. **Global Batch 3–5 Lock-Order Policy (Implementation Constraint — NOT Proof of Deadlock Freedom)**:
     - **Single Global Hierarchy**: Every transactional service across Batch 3 (inventory ledger, shortages, reservations/releases), Batch 4 (shipment readiness, packing, allocation, cancellation, dispatch `#1`, pre-handover reversal `§7.3`), and Batch 5 (carrier handover `#2` and delivery outcome/correction transitions `#3–#8`) MUST execute read-only preflight before acquiring locks, lock **only its required table subset** strictly following this single ascending global order (with deterministic `ASC` ordering across multiple rows within each table), and re-validate preflight assumptions under held locks before writing:
       `InventoryBalance (productVariantId ASC) -> Order (id ASC) -> InventoryShortage (detectedAt ASC, id ASC) -> OrderItem (id ASC) -> InventoryReservation (createdAt ASC, id ASC) -> Shipment (id ASC) -> ShipmentItem (id ASC) -> ShipmentDispatchItem (id ASC) -> AuditLog (targetAuditLogId ASC)`
     - **Domain Path Subsets**:
       - *Batch 3 inventory/shortage/reservation/release paths*: subset of `InventoryBalance (productVariantId ASC) -> Order (id ASC) -> InventoryShortage (detectedAt ASC, id ASC) -> OrderItem (id ASC) -> InventoryReservation (createdAt ASC, id ASC)` (never touches `Shipment`, `ShipmentItem`, or `ShipmentDispatchItem`).
       - *Batch 4 pure-shipment paths (`markShipmentReadyToDispatch`, `pack`, shipment item/composition edits)*: `Shipment (id ASC) -> ShipmentItem (id ASC)`.
       - *Batch 4 cross-domain paths (`allocate`, `cancel`, `§7.4 #1 dispatch`, `§7.3 pre-handover reversal`)*: required subset of `InventoryBalance -> Order -> InventoryShortage -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem`.
       - *Batch 5 handover, delivery outcome & correction paths (`§7.4 #2–#8`)*: `Shipment (id ASC) -> ShipmentItem (id ASC) -> ShipmentDispatchItem (id ASC)` (plus `-> AuditLog (targetAuditLogId ASC)` for Transition `#8`).
     - **Implicit PostgreSQL DML & Foreign-Key Locks**: In PostgreSQL, updating a parent row (`UPDATE "Shipment" SET "internalStatus" = ...`) acquires an exclusive row lock on `Shipment`, and inserting/updating FK-constrained child rows (`ShipmentItem`, `ShipmentDispatchItem`, `InventoryReservation`) acquires `FOR KEY SHARE` locks on referenced parent rows. Locking parent `Shipment` (`FOR UPDATE`, `id ASC`) **before** `ShipmentItem` **before** `ShipmentDispatchItem` inside Batch 5 `#2–#8` (and parent inventory/order/reservation rows before shipment rows in Batch 4) ensures both explicit `FOR UPDATE` locks and implicit `UPDATE`/FK locks acquire parent-before-child in the exact same direction, preventing AB-BA deadlocks against concurrent Batch 4 operations on the same partially dispatched `Shipment`.
     - **Mandatory Concurrency Verification Caveat**: Global lock ordering is a **mandatory implementation constraint, NOT proof of deadlock freedom** (because query plans, secondary unique-index contention, or omitted FK/DML paths can still fail if violated). Actual Batch 4 and Batch 5 transactions MUST be audited statement-by-statement and concurrency-tested against real PostgreSQL before claiming deadlock safety.

- **Migration & Backfill Requirements (Specification Only — No Migration Authorized Here)**:
  - New `Shipment` rows initialize with `readinessVersion = 0`, `readyVersion = null`, `readyAt = null`.
  - Future schema migration MUST backfill all existing `Shipment` rows with `readinessVersion = 0`, `readyVersion = null`, and `readyAt = null`.
  - No existing `Shipment` may be marked ready automatically from `internalStatus`, `packedQty`, AWB, labels, tracking fields, or `AuditLog` history; operators must explicitly invoke `markShipmentReadyToDispatch` on eligible existing shipments.

- **Mandatory Future Batch 4 & Batch 5 Verification Criteria (20 Verification Scenarios)**:
  1. Newly created shipment is not ready (`readinessVersion = 0, readyVersion = null, readyAt = null`).
  2. Explicit `markShipmentReadyToDispatch` records `readyVersion = readinessVersion` and `readyAt != null`.
  3. AWB creation or label generation does not establish readiness.
  4. Packing quantity changes invalidate readiness (`readinessVersion += 1, readyVersion = null, readyAt = null`).
  5. Allocation quantity changes invalidate readiness.
  6. `ShipmentItem` addition or removal invalidates readiness.
  7. Relevant cancellation changes invalidate readiness (respecting F.6 `unpack_first` fail-closed boundary).
  8. No-op fulfilment mutations do not increment `readinessVersion` or clear valid readiness.
  9. First dispatch (`SUM(dispatchedQty) == 0`) without readiness is rejected.
  10. First dispatch with stale `readyVersion != readinessVersion` is rejected.
  11. First dispatch with current readiness (`readyAt != null && readyVersion == readinessVersion`) succeeds only when all frozen §7.4 prerequisites pass.
  12. Subsequent partial dispatches (`SUM(dispatchedQty) > 0`) follow frozen `PARTIALLY_DISPATCHED` rules without requiring re-approval or auto-invalidating readiness solely due to valid dispatch increments.
  13. Full pre-handover reversal returning `SUM(dispatchedQty) == 0` invalidates readiness (`readinessVersion += 1, readyVersion = null, readyAt = null`) while retaining original `Shipment.dispatchedAt` and immutable dispatch/reversal history.
  14. Re-marking ready after full pre-handover reversal records a new approval bound to the incremented current `readinessVersion`.
  15. *Concurrency — Readiness Approval vs Fulfilment Mutations*: Concurrent `markShipmentReadyToDispatch` vs packing/allocation/cancellation/composition mutations serialize under `Shipment -> ShipmentItem` locks and can NEVER leave a stale approval capable of authorizing dispatch.
  16. *Concurrency — Same-Shipment Contention & Dispatch vs Readiness Invalidation*: Concurrent operations (including first dispatch vs readiness-invalidating mutations and concurrent `pack`/`cancel`/`markShipmentReadyToDispatch`) targeting the same `Shipment` & `ShipmentItem` rows serialize cleanly under real PostgreSQL without stale dispatch or torn `internalStatus` projections.
  17. *Concurrency — Inventory Reservation/Release vs Shipment Dispatch/Allocation/Cancellation*: Combined Batch 3 reservation/release/shortage operations executing concurrently with Batch 4 dispatch, allocation, and cancellation serialize under the global lock hierarchy against real PostgreSQL with zero deadlocks or balance/reservation drift.
  18. *Concurrency — Partial Dispatch vs Delivery/Handover Outcomes*: Concurrent Batch 4 dispatch (`Transition #1`) and Batch 5 handover/delivery outcome/correction transitions (`Transitions #2–#8`) targeting the same partially dispatched `Shipment` and distinct/overlapping `ShipmentDispatchItem`s validate `Shipment -> ShipmentItem -> ShipmentDispatchItem` alignment (including implicit `UPDATE Shipment.internalStatus`) without AB-BA deadlocks.
  19. *Concurrency — Full Pre-Handover Reversal vs Delivery/Handover Outcomes (Where Applicable)*: Concurrent Batch 4 pre-handover reversal (`§7.3`) and Batch 5 handover/outcome transitions (`§7.4 #2–#8`) on multi-batch or mixed-custody shipments verify mutually exclusive custody gating (`sellerCustodyQty(d)` vs `carrierInTransitQty(d)`) and conflict-free lock acquisition against real PostgreSQL.
  20. *Concurrency — Multi-Item & Multi-Variant Cross-Batch Contention*: Concurrent multi-`ShipmentItem` and multi-`ProductVariant` transactions overlapping in opposing item/SKU input orders verify deterministic ascending row-lock sorting (`productVariantId ASC`, `Order.id ASC`, `OrderItem.id ASC`, `InventoryReservation.createdAt ASC, id ASC`, `Shipment.id ASC`, `ShipmentItem.id ASC`, `ShipmentDispatchItem.id ASC`) under real PostgreSQL with zero deadlocks or invariant violations.

### 7.1 `ShipmentItem` Cumulative Quantities & Invariants (PROPOSED)
All quantities on `ShipmentItem` (`@@unique([shipmentId, orderItemId])`) are non-negative unit counts: `allocatedQty > 0`, `packedQty`, `dispatchedQty`, `handedOverQty`, `cancelledQty`, `deliveredQty`, `deliveryFailedQty` (current distinct units in failed-delivery state), `rtoInitiatedQty`, `rtoReceivedQty`.
- **CHECK Invariants**: `packedQty <= allocatedQty - cancelledQty`, `dispatchedQty <= packedQty`, `handedOverQty <= dispatchedQty`, `cancelledQty <= allocatedQty - dispatchedQty`, `deliveredQty + deliveryFailedQty + rtoInitiatedQty <= handedOverQty`, `rtoReceivedQty <= rtoInitiatedQty`. *(Because `handedOverQty <= dispatchedQty`, delivery, failed, and RTO outcomes can never exceed either carrier-handed-over quantity or total dispatched quantity.)*
- **Derived**: `remainingUndispatchedQty = allocatedQty - dispatchedQty - cancelledQty`; `sellerCustodyQty = dispatchedQty - handedOverQty >= 0`; `carrierInTransitQty = handedOverQty - deliveredQty - deliveryFailedQty - rtoInitiatedQty >= 0`; `inTransitQty = dispatchedQty - deliveredQty - deliveryFailedQty - rtoInitiatedQty = sellerCustodyQty + carrierInTransitQty >= 0`.

### 7.2 `ShipmentDispatchItem` Immutability, Per-Dispatch Handover & Per-Dispatch Outcome Attribution (PROPOSED — `MVP REQUIRED`)
- **`ShipmentDispatchItem` is 100% Immutable**: Stores `id`, `workspaceId`, `shipmentId`, `shipmentItemId`, `orderItemId`, `entryType` (`DISPATCH | REVERSAL`), `parentDispatchItemId?`, `dispatchEventId`, `dispatchSequence`, `dispatchQty > 0`, `dispatchUnitCostSnapshot` (`Decimal(12,2)` INR), `currency` (`INR`), `reservationAllocationsJson`, `idempotencyKey @unique`, `dispatchedAt`. Holds **zero** mutable fields.
- **Per-Dispatch Custody & Delivery Outcome Quantities (`AuditLog` Projections)**:
  Every quantity-changing handover or delivery/RTO event (`CARRIER_HANDOVER_CONFIRMED`, `CARRIER_HANDOVER_CORRECTED`, `CARRIER_RETURN_TO_SELLER`, `DELIVERY_CONFIRMED`, `DELIVERY_FAILED`, `RTO_INITIATED`, `RTO_RECEIVED`, `DELIVERY_CORRECTED`) and `DELIVERY_RETRY_ATTEMPTED` is recorded as an append-only `AuditLog` event referencing **exactly one `ShipmentDispatchItem` with `entryType = DISPATCH`** (`resource = 'ShipmentDispatchItem'`, `resourceId = d.id`, indexed by `@@index([workspaceId, resource, resourceId])`). For each `DISPATCH` row `d`:
  - `unreversedQty(d) = d.dispatchQty - priorReversals(d)` (net non-reversed dispatched units for `d`).
  - `effectiveHandedOver(d)` = net sum of signed handover `qtyDelta`s (`CARRIER_HANDOVER_CONFIRMED` + `CARRIER_HANDOVER_CORRECTED` + `CARRIER_RETURN_TO_SELLER`) for `d`.
  - `sellerCustodyQty(d) = unreversedQty(d) - effectiveHandedOver(d) >= 0` (dispatched units still in seller custody, not handed over to the carrier).
  - `deliveredQty(d)` = `SUM(DELIVERY_CONFIRMED.qtyDelta)` minus `SUM(DELIVERY_CORRECTED.qtyDelta)` for `d` *(each `DELIVERY_CORRECTED` references an accepted `DELIVERY_CONFIRMED` `targetAuditLogId`, enforces `0 < q <= remainingCorrectableQty(targetAuditLogId)`, and records explicit `correctionDestination IN ('CARRIER_IN_TRANSIT', 'RTO_INITIATED')`)*.
  - `deliveryFailedQty(d)` = `DELIVERY_FAILED` minus (`DELIVERY_CONFIRMED[from=FAILED]` + `RTO_INITIATED[from=FAILED]`) deltas for `d`.
  - `rtoInitiatedQty(d)` = `SUM(RTO_INITIATED.qtyDelta)` plus `SUM(DELIVERY_CORRECTED[correctionDestination = 'RTO_INITIATED'].qtyDelta)` for `d`.
  - `rtoReceivedQty(d)` = `RTO_RECEIVED` deltas for `d` (`0 <= rtoReceivedQty(d) <= rtoInitiatedQty(d)`).
  - `carrierInTransitQty(d) = effectiveHandedOver(d) - deliveredQty(d) - deliveryFailedQty(d) - rtoInitiatedQty(d) >= 0` (the exact quantity of `d` that is **both** still in the in-transit outcome state **and** currently attributable to carrier custody; eligible for `IN_TRANSIT` delivery/failure/RTO transitions as well as carrier-return or negative handover correction; automatically increases by `q` when `DELIVERY_CORRECTED` specifies `correctionDestination = 'CARRIER_IN_TRANSIT'`).
  - `inTransitQty(d) = unreversedQty(d) - deliveredQty(d) - deliveryFailedQty(d) - rtoInitiatedQty(d) = sellerCustodyQty(d) + carrierInTransitQty(d) >= 0` *(must NEVER be used directly to authorize `DELIVERY_CONFIRMED`, `DELIVERY_FAILED`, or `RTO_INITIATED` because `sellerCustodyQty(d)` has not been handed over to the carrier)*.
  - **Mandatory Per-Dispatch Custody, Outcome & Cumulative-Correction Invariants**:
    $$0 \le \text{deliveredQty}(d) + \text{deliveryFailedQty}(d) + \text{rtoInitiatedQty}(d) \le \text{effectiveHandedOver}(d) \le \text{unreversedQty}(d)$$
    $$\text{previouslyCorrectedQty}(\text{targetAuditLogId}) \le \text{originalDeliveryQty}(\text{targetAuditLogId}) \implies \text{remainingCorrectableQty}(\text{targetAuditLogId}) \ge 0$$
- **Signed Per-Dispatch Handover Events & Outcome-Conflict Protection**:
  - `CARRIER_HANDOVER_CONFIRMED`: **Positive** `qtyDelta > 0`; requires `qtyDelta <= sellerCustodyQty(d)` (so `effectiveHandedOver(d) + qtyDelta <= unreversedQty(d)`). Moves units from `sellerCustodyQty(d)` to `carrierInTransitQty(d)`.
  - `CARRIER_HANDOVER_CORRECTED`: **Signed** `qtyDelta != 0`; **must** reference `targetAuditLogId` + `targetIdempotencyKey` of the original handover event (`idempotencyKey = "handover:corr:{wsId}:{d.id}:{targetAuditLogId}:{clientUuid}"`). Cumulative corrections cannot invert or exceed the original event's `qtyDelta`. If `qtyDelta > 0`, requires `qtyDelta <= sellerCustodyQty(d)`. If `qtyDelta < 0`, requires `|qtyDelta| <= carrierInTransitQty(d)` so `effectiveHandedOver(d)` is **never** reduced below `deliveredQty(d) + deliveryFailedQty(d) + rtoInitiatedQty(d)`.
  - `CARRIER_RETURN_TO_SELLER`: **Negative** `qtyDelta < 0`; moves units from carrier custody back to seller custody. Strictly requires `|qtyDelta| <= carrierInTransitQty(d)` (can return only units still in carrier custody without delivery, failure, or RTO outcomes).
  - **Fail-Closed Handover Conflict Handling**: If an external `CARRIER_RETURN_TO_SELLER` or negative `CARRIER_HANDOVER_CORRECTED` event would leave `effectiveHandedOver(d) < deliveredQty(d) + deliveryFailedQty(d) + rtoInitiatedQty(d)` (`|qtyDelta| > carrierInTransitQty(d)`), reject the automated mutation (`409` `HANDOVER_OUTCOME_CONFLICT`) and log `AuditLog(HANDOVER_CONFLICT_REVIEW_REQUIRED)` for manual operational review without rewriting historical `AuditLog` events.
- **Aggregate Reconciliation Equations** *(updated atomically in the same transaction as the `AuditLog` event under `FOR UPDATE` on `Shipment`, `ShipmentItem`, and `d` following the §7.0 global lock order)*:
  - `ShipmentItem.handedOverQty = SUM(effectiveHandedOver(d))`
  - `ShipmentItem.deliveredQty = SUM(deliveredQty(d))`
  - `ShipmentItem.deliveryFailedQty = SUM(deliveryFailedQty(d))`
  - `ShipmentItem.rtoInitiatedQty = SUM(rtoInitiatedQty(d))`
  - `ShipmentItem.rtoReceivedQty = SUM(rtoReceivedQty(d))`
  - Derived totals: `ShipmentItem.sellerCustodyQty = SUM(sellerCustodyQty(d))`; `ShipmentItem.carrierInTransitQty = SUM(carrierInTransitQty(d))`; `ShipmentItem.inTransitQty = SUM(inTransitQty(d)) = SUM(sellerCustodyQty(d) + carrierInTransitQty(d))`.
- **Fail-Closed Ambiguous Attribution**: If an external event lacks a `ShipmentDispatchItem` reference on a `ShipmentItem` with `> 1` `DISPATCH` batch, reject automated mutation (`AMBIGUOUS_DISPATCH_ATTRIBUTION`) and log `AuditLog(DELIVERY_ATTRIBUTION_REVIEW_REQUIRED)` for manual review rather than guessing.
- **Per-Dispatch Reversal Eligibility (`maxReversible(d)`)**:
  Permitted **only** for `d`'s own units still in seller custody (`sellerCustodyQty(d)`) and with **zero** delivery/failed/RTO outcomes (never using aggregate `ShipmentItem` counters as a substitute):
  $$\text{maxReversible}(d) = \min\Big(\text{unreversedQty}(d) - \text{effectiveHandedOver}(d),\; \text{unreversedQty}(d) - \text{deliveredQty}(d) - \text{deliveryFailedQty}(d) - \text{rtoInitiatedQty}(d)\Big)$$
  *(Under the carrier-custody invariant `outcomes(d) <= effectiveHandedOver(d)`, `sellerCustodyQty(d) = unreversedQty(d) - effectiveHandedOver(d)` is always `<= unreversedQty(d) - outcomes(d)`, so both custody and outcome boundaries align.)*
- **Shipment-Level `handoverStatus` (Derived from Effective Handover)**:
  - `PENDING_HANDOVER`: `SUM(handedOverQty) == 0` and no active return-to-seller history.
  - `PARTIALLY_HANDED_OVER`: `0 < SUM(handedOverQty) < SUM(dispatchedQty)`.
  - `HANDED_OVER`: `SUM(handedOverQty) == SUM(dispatchedQty) > 0`.
  - `RETURNED_TO_SELLER`: `SUM(handedOverQty) == 0` following `CARRIER_RETURN_TO_SELLER` (returned units are never counted as handed over) or `rtoReceivedQty == dispatchedQty`.
- **Worked Carrier-Custody & Batch-Isolation Examples**:
  1. *Handover Gate Rejects Over-Custody Delivery (`D1 = 10`, handed over = 6)*: `effectiveHandedOver(D1) = 6`, `sellerCustodyQty(D1) = 4`, `carrierInTransitQty(D1) = 6` (`inTransitQty(D1) = 10`). Attempting `DELIVERY_CONFIRMED` (`q = 7`) is **rejected (`409`)** because `7 > carrierInTransitQty(D1) = 6` even though `7 <= inTransitQty(D1) = 10`.
  2. *Partial Handover Followed by Partial Delivery (`D1 = 10`, handed over = 6, delivered = 4)*: `DELIVERY_CONFIRMED` (`q = 4`) is **accepted** (`4 <= 6`), leaving `deliveredQty(D1) = 4`, `carrierInTransitQty(D1) = 2`, `sellerCustodyQty(D1) = 4`, `maxReversible(D1) = 4`.
  3. *Return-to-Seller Bounded by `carrierInTransitQty(d)` (continuing Example 2: `D1 = 10, effectiveHandedOver = 6, delivered = 4, carrierInTransit = 2`)*:
     - Attempting `CARRIER_RETURN_TO_SELLER` (`q = 3`, `qtyDelta = -3`) is **rejected (`409` `HANDOVER_OUTCOME_CONFLICT`)** and logs `HANDOVER_CONFLICT_REVIEW_REQUIRED` because `3 > carrierInTransitQty(D1) = 2`.
     - Recording `CARRIER_RETURN_TO_SELLER` (`q = 2`, `qtyDelta = -2`) is **accepted** (`2 <= carrierInTransitQty(D1)`): `effectiveHandedOver(D1)` becomes `4`, `carrierInTransitQty(D1) = 0`, `sellerCustodyQty(D1) = 6`, and `maxReversible(D1) = MIN(10 - 4, 10 - 4) = 6`.
  4. *Negative Handover Correction Cannot Violate Recorded Outcomes (continuing Example 2: `D1 = 10, effectiveHandedOver = 6, delivered = 4`)*: Attempting `CARRIER_HANDOVER_CORRECTED` (`qtyDelta = -3`, reducing `effectiveHandedOver(D1)` to `3`) is **rejected (`409` `HANDOVER_OUTCOME_CONFLICT`)** because `3 < deliveredQty(D1) = 4` (`|qtyDelta| = 3 > carrierInTransitQty(D1) = 2`), and logs `HANDOVER_CONFLICT_REVIEW_REQUIRED`.
  5. *Signed Handover Sequence & Reversal (`D1 = 10`, outcomes = 0)*: `CARRIER_HANDOVER_CONFIRMED (+6)` -> `effectiveHandedOver(D1) = 6`; `CARRIER_RETURN_TO_SELLER (-2)` -> `4`; `CARRIER_HANDOVER_CORRECTED (-1)` -> `effectiveHandedOver(D1) = 3`, `ShipmentItem.handedOverQty = 3`, `carrierInTransitQty(D1) = 3`, `maxReversible(D1) = MIN(10 - 3, 10 - 0) = 7`.
  6. *Two-Dispatch Batch Isolation (`ShipmentItem` allocated = 10: `D1 = 5`, `D2 = 5`)*:
     - `D1`: `effectiveHandedOver(D1) = 0`, `sellerCustodyQty(D1) = 5`, `carrierInTransitQty(D1) = 0`, `deliveredQty(D1) = 0`, `deliveryFailedQty(D1) = 0`, `rtoInitiatedQty(D1) = 0` (`inTransitQty(D1) = 5`).
     - `D2`: `effectiveHandedOver(D2) = 5`, `sellerCustodyQty(D2) = 0`, `deliveredQty(D2) = 3`, `deliveryFailedQty(D2) = 1`, `rtoInitiatedQty(D2) = 0`, `carrierInTransitQty(D2) = 1` (`inTransitQty(D2) = 1`).
     - Aggregate `ShipmentItem`: `dispatchedQty=10, handedOverQty=5, deliveredQty=3, deliveryFailedQty=1, sellerCustodyQty=5, carrierInTransitQty=1, inTransitQty=6`.
     - Any delivery/failure/RTO event targeting `D1` is **rejected (`409`)** because `carrierInTransitQty(D1) = 0` (`D2`'s handover never authorizes outcomes on `D1`).
     - `maxReversible(D2) = MIN(5 - 5, 5 - 3 - 1 - 0) = 0` (blocked by custody + outcomes); `maxReversible(D1) = MIN(5 - 0, 5 - 0 - 0 - 0) = 5` (`D1` can still reverse all 5 units; `D2`'s handover and outcomes never block `D1`).
- **Transactional Aggregate Invariant** *(enforced via `FOR UPDATE` on `Shipment -> ShipmentItem` + service rules following the §7.0 global lock order)*:
  $$\text{ShipmentItem.dispatchedQty} = \sum_{\text{entryType}=\text{DISPATCH}} \text{dispatchQty} - \sum_{\text{entryType}=\text{REVERSAL}} \text{dispatchQty}$$

### 7.3 Original Dispatch vs. Reversal Allocation Snapshots (PROPOSED)
1. **Original `DISPATCH` `reservationAllocationsJson` Schema** (immutable):
   ```json
   [
     { "reservationId": "R1", "orderItemId": "OI1", "productVariantId": "PV1", "workspaceId": "WS1", "consumedQty": 4, "attributedDispatchQty": 4, "allocationSeq": 0 },
     { "reservationId": "R2", "orderItemId": "OI1", "productVariantId": "PV1", "workspaceId": "WS1", "consumedQty": 6, "attributedDispatchQty": 6, "allocationSeq": 1 }
   ]
   ```
2. **Immutable `REVERSAL` `reservationAllocationsJson` Schema** (permanent record of exact restored allocations):
   ```json
   [
     { "parentDispatchItemId": "D1", "parentAllocationSeq": 1, "reservationId": "R2", "orderItemId": "OI1", "productVariantId": "PV1", "workspaceId": "WS1", "reversedQty": 3, "reversalSeq": 0 }
   ]
   ```
- **Worked Example (Original `D1`: `R1: 4, R2: 6`; Partial Reversal of `3` units & Full Reversal Invalidation)**:
  - Read-only preflight resolves involved `productVariantId`, `OrderItem`, and `R1`, `R2` from `D1`; acquire locks in reconciled order: `InventoryBalance (productVariantId ASC) -> OrderItem (id ASC) -> InventoryReservation (createdAt ASC, id ASC) -> Shipment (id ASC) -> ShipmentItem (id ASC) -> ShipmentDispatchItem (id ASC)` (re-validating preflight identity under locks). Compute remaining unreversed per allocation: `R1: 4`, `R2: 6`. Walk in reverse `parentAllocationSeq` (`1` first): restore `3` units from `R2`.
  - Write `REVERSAL` `REV1` with `reservationAllocationsJson = [{ parentDispatchItemId: D1, parentAllocationSeq: 1, reservationId: R2, reversedQty: 3, reversalSeq: 0 }]` (`idempotencyKey = "sdi:rev:D1:1"`). Decrement `R2.consumedQty -= 3`, increment `onHandQty += 3`, `reservedQty += 3`.
  - **Full Pre-Handover Reversal (`SUM(ShipmentItem.dispatchedQty) == 0`)**: Preserve `packedQty`, retain original `Shipment.dispatchedAt` (recording that a dispatch occurred; never clear or rewrite it), preserve immutable `DISPATCH` and `REVERSAL` rows, invalidate readiness (`Shipment.readinessVersion += 1, readyVersion = null, readyAt = null`), and recompute `Shipment.internalStatus` per §7.6 from actual `ShipmentItem` quantities and invalidated readiness (e.g., `PACKED` when remaining non-cancelled units stay fully packed). An explicit new `markShipmentReadyToDispatch` approval is required before a new first-dispatch attempt.
  - Cumulative limit: `SUM(REVERSAL.reversedQty for (D1, R_i)) <= D1.attributedDispatchQty(R_i)`. Never reconstruct from current `InventoryBalance`; malformed/legacy snapshots fail closed (`INVALID_ALLOCATION_SNAPSHOT`) and route to manual review.

### 7.4 Complete 8-Transition Delivery Quantity Contract (PROPOSED)

*(All outcome transitions #2–#8 execute inside one `prisma.$transaction`, run read-only preflight before acquiring locks, acquire `FOR UPDATE` row locks strictly following the §7.0 global lock order—(1) `Shipment` (`ORDER BY id ASC`), (2) `ShipmentItem` (`ORDER BY id ASC`), (3) `ShipmentDispatchItem` `d` (`entryType = DISPATCH`, `ORDER BY id ASC` if multiple), and (4) for Transition #8, the target `DELIVERY_CONFIRMED` `AuditLog` row `targetAuditLogId`—re-validate preflight & `d` belonging to the same workspace/shipment/shipmentItem/orderItem under held locks, append the `AuditLog` event (`resource = 'ShipmentDispatchItem'`, `resourceId = d.id`), update `ShipmentItem` counters and `Shipment.internalStatus` (§7.6) atomically under held locks (aligning implicit `UPDATE "Shipment"` and FK locks with `Shipment`-first ordering), and return idempotent success on duplicate `AuditLog.idempotencyKey`. Every `IN_TRANSIT` outcome transition (#3 `IN_TRANSIT`, #4, #6 `IN_TRANSIT`) is gated strictly by `carrierInTransitQty(d)`—never by `inTransitQty(d)`—so unhanded-over seller-custody units cannot enter delivery, failure, or RTO states.)*

| # | Transition | Preconditions & Locks (`FOR UPDATE`) | Per-Dispatch & Aggregate Counter / Stock Changes | Idempotency Key & Audit Action | Invalid Transition |
|---|---|---|---|---|---|
| 1 | **Dispatch (`q`)** | `q <= packedQty - dispatchedQty`; **First dispatch (`SUM(ShipmentItem.dispatchedQty) == 0`)** additionally requires valid readiness (`Shipment.readyAt != null && Shipment.readyVersion == Shipment.readinessVersion`); subsequent partial dispatch (`SUM(ShipmentItem.dispatchedQty) > 0`) follows frozen partial-dispatch rules without requiring re-approval; all frozen dispatch prerequisites hold; lock `InventoryBalance -> Order -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem` strictly following §7.0 global lock order (and write `ShipmentDispatchItem` + strict `AuditLog` atomically) | `dispatchedQty += q` (enters `sellerCustodyQty(d)` until handed over); `onHandQty -= q`, `reservedQty -= q`, `res.consumedQty += q`; does NOT auto-invalidate readiness solely because a valid partial dispatch increments `dispatchedQty`; recompute `Shipment.internalStatus` (§7.6) | `sdi:{shipmentItemId}:{dispatchEventId}`; `DISPATCH_RECORDED` | `409` over-dispatch, missing/stale first-dispatch readiness, or missing frozen prerequisite |
| 2 | **Courier Handover (`q`)** | `q <= sellerCustodyQty(d)` (`unreversedQty(d) - effectiveHandedOver(d)`); lock `Shipment -> ShipmentItem -> d` | `effectiveHandedOver(d) += q`, `handedOverQty += q` (`carrierInTransitQty(d) += q`, `sellerCustodyQty(d) -= q`); **0** inv/res change | `handover:{wsId}:{d.id}:{eventId}`; `CARRIER_HANDOVER_CONFIRMED` | `409` already handed over / exceeds `sellerCustodyQty(d)` |
| 3 | **Delivery Success (`q`)** | `source = IN_TRANSIT` (`q <= carrierInTransitQty(d)`) OR `FAILED` (`q <= deliveryFailedQty(d)`); lock `Shipment -> ShipmentItem -> d` | `deliveredQty(d) += q`, `deliveredQty += q`; (`carrierInTransitQty(d) -= q` if `IN_TRANSIT`, or `deliveryFailedQty(d) -= q`, `deliveryFailedQty -= q` if `FAILED`); **0** inv/res change | `deliv:success:{wsId}:{d.id}:{src}:{eventId}`; `DELIVERY_CONFIRMED` | `409` exceeds `carrierInTransitQty(d)` (unhanded-over rejected) or `deliveryFailedQty(d)` |
| 4 | **Delivery Failure (`q`)** | `q <= carrierInTransitQty(d)`; lock `Shipment -> ShipmentItem -> d` | `deliveryFailedQty(d) += q`, `deliveryFailedQty += q` (`carrierInTransitQty(d) -= q`); **0** inv/res change | `deliv:fail:{wsId}:{d.id}:{eventId}`; `DELIVERY_FAILED` | `409` exceeds `carrierInTransitQty(d)` |
| 5 | **Retry After Failure (`q`)** | `q <= deliveryFailedQty(d)`; lock `Shipment -> ShipmentItem -> d` | **0** qty/custody/inv/res change (subsequent outcome uses #3 `FAILED` or #6 `FAILED`; preserves `effectiveHandedOver(d)` without double-counting) | `deliv:retry:{wsId}:{d.id}:{eventId}`; `DELIVERY_RETRY_ATTEMPTED` | `409` if `deliveryFailedQty(d) == 0` |
| 6 | **RTO Initiation (`q`)** | `source = FAILED` (`q <= deliveryFailedQty(d)`) OR `IN_TRANSIT` (`q <= carrierInTransitQty(d)`); lock `Shipment -> ShipmentItem -> d` | `rtoInitiatedQty(d) += q`, `rtoInitiatedQty += q`; (`carrierInTransitQty(d) -= q` if `IN_TRANSIT`, or `deliveryFailedQty(d) -= q`, `deliveryFailedQty -= q` if `FAILED`); **0** inv/res change | `deliv:rto:{wsId}:{d.id}:{src}:{eventId}`; `RTO_INITIATED` | `409` exceeds `carrierInTransitQty(d)` or `deliveryFailedQty(d)` |
| 7 | **RTO Receipt (`q`)** | `q <= rtoInitiatedQty(d) - rtoReceivedQty(d)` *(all `rtoInitiatedQty(d)` already proven in `effectiveHandedOver(d)`)*; lock `Shipment -> ShipmentItem -> d` | `rtoReceivedQty(d) += q`, `rtoReceivedQty += q`; **0** inv/res change (stock waits for `ReturnInspection`) | `deliv:rtorecv:{wsId}:{d.id}:{eventId}`; `RTO_RECEIVED` | `409` exceeds initiated |
| 8 | **Delivery Correction (`q`)** | Target `targetAuditLogId` exists, is accepted `DELIVERY_CONFIRMED`, matches `workspaceId`/`shipmentId`/`shipmentItemId`/`d`, and `targetIdempotencyKey` matches; `q > 0`; `q <= remainingCorrectableQty(targetAuditLogId)`; `q <= deliveredQty(d)`; `correctionDestination IN ('CARRIER_IN_TRANSIT', 'RTO_INITIATED')`; lock `Shipment -> ShipmentItem -> d -> targetAuditLogId` | `deliveredQty(d) -= q`, `deliveredQty -= q`; if `CARRIER_IN_TRANSIT`: `carrierInTransitQty(d) += q` (`effectiveHandedOver(d)` preserved, `0` failed/RTO change); if `RTO_INITIATED`: `rtoInitiatedQty(d) += q`, `rtoInitiatedQty += q` (`0` failed/in-transit change); **0** inv/res change | `deliv:corr:{wsId}:{d.id}:{targetAuditLogId}:{clientUuid}`; `DELIVERY_CORRECTED` *(stores `targetAuditLogId`, `targetIdempotencyKey`, `qtyDelta`, `correctionDestination`)* | `409` invalid target, `q <= 0`, exceeds `remainingCorrectableQty(targetAuditLogId)` or `deliveredQty(d)`, or custody invariant violation |

- **Transition #8 Cumulative Correction Cap, Concurrency & Destination Rules**:
  - **Cumulative Cap Formulas** *(computed in-transaction while holding `FOR UPDATE` locks on `Shipment`, `ShipmentItem`, `d`, and `targetAuditLogId`)*:
    $$\text{previouslyCorrectedQty}(\text{targetAuditLogId}) = \sum_{\substack{e \in \text{accepted } \text{DELIVERY\_CORRECTED} \\ e.\text{targetAuditLogId} = \text{targetAuditLogId}}} e.\text{qtyDelta}$$
    $$\text{remainingCorrectableQty}(\text{targetAuditLogId}) = \text{originalDeliveryQty}(\text{targetAuditLogId}) - \text{previouslyCorrectedQty}(\text{targetAuditLogId})$$
  - **Mandatory Eligibility & Invariants**: The target event must be an existing, accepted `DELIVERY_CONFIRMED` `AuditLog` event belonging to the exact same `workspaceId`, `shipmentId`, `shipmentItemId`, and `ShipmentDispatchItem` `d` (`entryType = DISPATCH`). Every correction must satisfy `q > 0`, `q <= remainingCorrectableQty(targetAuditLogId)`, `q <= deliveredQty(d)`, and preserve `0 <= deliveredQty(d) + deliveryFailedQty(d) + rtoInitiatedQty(d) <= effectiveHandedOver(d) <= unreversedQty(d)` (plus aggregate reconciliation equations in §7.2). Because each unit of `originalDeliveryQty(targetAuditLogId)` can be decremented at most once cumulatively across all corrections targeting `targetAuditLogId`, repeated/split corrections can never exceed the original delivered quantity.
  - **Explicit Correction Destinations**: Every `DELIVERY_CORRECTED` event **must** explicitly record `correctionDestination`:
    - `CARRIER_IN_TRANSIT`: Decrements `deliveredQty(d)` and restores `q` to `carrierInTransitQty(d)` (keeping `effectiveHandedOver(d)` intact in carrier custody without duplicating delivery, failure, or RTO counts).
    - `RTO_INITIATED`: Decrements `deliveredQty(d)` and reclassifies `q` directly into `rtoInitiatedQty(d)` (and `ShipmentItem.rtoInitiatedQty`), preserving `carrierInTransitQty(d)` and `effectiveHandedOver(d)` without duplicating quantities.
  - **Atomicity, Lock Serialization & Idempotent Retries**: Locking `Shipment -> ShipmentItem -> d -> targetAuditLogId` serializes concurrent corrections against the same delivery event (`T2` cannot read or commit until `T1` commits or rolls back). Recomputing `remainingCorrectableQty(targetAuditLogId)` after lock acquisition, updating `ShipmentItem` projections, and inserting the append-only `DELIVERY_CORRECTED` `AuditLog` row in the **same** `prisma.$transaction` prevents collective over-correction. Every correction request carries a unique `idempotencyKey = "deliv:corr:{wsId}:{d.id}:{targetAuditLogId}:{clientUuid}"`; on `P2002` (§7.5), the transaction rolls back all counter changes, verifies matching `workspaceId`/`resourceId`/`targetAuditLogId`/payload, and returns idempotent success without reapplying `q`.

- **Worked Delivery & Cumulative-Correction Examples**:
  1. *Failed-Delivery Retry Followed by Partial Delivery & Partial RTO (Custody Preserved, Zero Double-Counting)*: `D1` has `dispatchedQty = 4`, `effectiveHandedOver(D1) = 4`, `carrierInTransitQty(D1) = 4`, `sellerCustodyQty(D1) = 0`. Event 1 (`deliv:fail:...`): 4 fail -> `deliveryFailedQty(D1) = 4, carrierInTransitQty(D1) = 0` (`effectiveHandedOver(D1)` remains `4`). Event 2 (`deliv:retry:...`): retry logged (`0` qty/custody change; no double-counting). Event 3 (`deliv:success:...` from `FAILED`): 2 delivered -> `deliveryFailedQty(D1) = 2, deliveredQty(D1) = 2` (`carrierInTransitQty(D1) = 0`, `delivered + failed + rto = 4 == effectiveHandedOver(D1)`). Event 4 (`deliv:rto:...` from `FAILED`): 2 enter RTO -> `deliveryFailedQty(D1) = 0, deliveredQty(D1) = 2, rtoInitiatedQty(D1) = 2` (custody invariant `2 + 0 + 2 <= 4 <= 4` holds throughout).
  2. *Split Corrections Exhausting Original Delivery (`4 -> 3 -> 1 -> 0`)*: Accepted `DELIVERY_CONFIRMED` `AL1` on `D1` has `originalDeliveryQty(AL1) = 4` (`deliveredQty(D1) = 4`, `remainingCorrectableQty(AL1) = 4`). First `DELIVERY_CORRECTED` (`q = 3`, `correctionDestination = 'CARRIER_IN_TRANSIT'`, `clientUuid = uuid1`) satisfies `3 <= 4` -> **accepted** (`deliveredQty(D1) = 1`, `carrierInTransitQty(D1) = 3`, `previouslyCorrectedQty(AL1) = 3`, `remainingCorrectableQty(AL1) = 1`). Second `DELIVERY_CORRECTED` (`q = 1`, `correctionDestination = 'RTO_INITIATED'`, `clientUuid = uuid2`) satisfies `1 <= 1` -> **accepted** (`deliveredQty(D1) = 0`, `carrierInTransitQty(D1) = 3`, `rtoInitiatedQty(D1) = 1`, `previouslyCorrectedQty(AL1) = 4`, `remainingCorrectableQty(AL1) = 0`; total outcome + custody invariant `0 + 0 + 1 + 3 = 4 == effectiveHandedOver(D1)` holds).
  3. *Cumulative Over-Correction Rejected (`4 -> 3 -> 2 Rejected`)*: Continuing from `AL1` (`originalDeliveryQty(AL1) = 4`), after the first `DELIVERY_CORRECTED` (`q = 3`) is accepted (`remainingCorrectableQty(AL1) = 1`), a second correction requesting `q = 2` (even though `2 <= originalDeliveryQty(AL1) = 4`) fails `q <= remainingCorrectableQty(AL1)` (`2 <= 1` is false) -> **rejected (`409`)** with zero state mutation.
  4. *Concurrent Corrections Serialized by Target Lock (`4` with two concurrent `q = 3` requests)*: Two concurrent requests `T1` (`q = 3`, `clientUuid = u1`) and `T2` (`q = 3`, `clientUuid = u2`) target the same `AL1` (`originalDeliveryQty(AL1) = 4`). Both follow lock order `Shipment -> ShipmentItem -> D1 -> AL1` (`FOR UPDATE`). `T1` acquires the locks first, computes `remainingCorrectableQty(AL1) = 4`, accepts `3`, writes `DELIVERY_CORRECTED(qtyDelta=3)`, updates `ShipmentItem`, and commits. `T2` unblocks only after `T1` commits, reads committed `previouslyCorrectedQty(AL1) = 3`, computes `remainingCorrectableQty(AL1) = 1`, and rejects `3 <= 1` (`409`) — total accepted corrections against `AL1` cannot exceed `4`.
  5. *Idempotent Retry of Same Correction Request*: Retrying `T1` (`q = 3`, same `idempotencyKey = "deliv:corr:{wsId}:{D1.id}:{AL1}:{u1}"`) hits the `AuditLog.idempotencyKey @unique` constraint (`P2002`), rolls back any uncommitted transaction work, verifies `workspaceId`, `resourceId`, and target match, and returns **idempotent success** without decrementing `deliveredQty(D1)` or increasing `carrierInTransitQty(D1)` / `rtoInitiatedQty(D1)` a second time.

### 7.5 Authoritative `AuditLog.idempotencyKey` Index Design (PROPOSED Phase 3.2 Addition)
- **Single Authoritative Approach**: Add `idempotencyKey String? @unique` directly in Prisma `schema.prisma` (`AuditLog` model), plus `@@index([workspaceId, resource, resourceId])`.
  - **PostgreSQL Semantics & Migration SQL**: Prisma generates `"idempotencyKey" TEXT` and `CREATE UNIQUE INDEX "AuditLog_idempotencyKey_key" ON "AuditLog"("idempotencyKey");` (NO separate custom partial `WHERE "idempotencyKey" IS NOT NULL` index!). In PostgreSQL, a standard `UNIQUE` index on a nullable column naturally allows unlimited `NULL` rows (`NULL != NULL`) while enforcing global uniqueness across all non-null keys (`"deliv:{wsId}:..."`, `"handover:{wsId}:..."`). This guarantees **zero** duplicate indexes and **zero** Prisma schema drift.
- **Atomic Commit & `P2002` Handling**: `ShipmentItem` update + `AuditLog` insert run in one `prisma.$transaction`. On `P2002`, normalize `error.meta?.target` (array or string) and check `target.some(t => t === "idempotencyKey" || t === "AuditLog_idempotencyKey_key")`. Only on an `idempotencyKey` match, fetch the existing `AuditLog` (verifying `workspaceId` & `resourceId`) and return idempotent success; any other `P2002` or error re-throws and rolls back atomically.

### 7.6 Deterministic `Shipment.internalStatus` Precedence Table (PROPOSED)
Persisted on `Shipment.internalStatus` as an **atomic cached projection** updated in the same transaction as `ShipmentItem` / `Shipment` readiness / handover changes (never an independent source of truth). Evaluated top-to-bottom across all `ShipmentItem`s and persisted readiness fields (`readinessVersion`, `readyVersion`, `readyAt`) of the `Shipment` *(requiring invariants `SUM(deliveredQty + deliveryFailedQty + rtoInitiatedQty) <= SUM(handedOverQty) <= SUM(dispatchedQty)`, `SUM(inTransitQty) == SUM(sellerCustodyQty + carrierInTransitQty) == SUM(dispatchedQty - deliveredQty - deliveryFailedQty - rtoInitiatedQty)`, and `SUM(rtoReceivedQty) <= SUM(rtoInitiatedQty)`; any violation triggers `INVALID_QUANTITY_INVARIANT` for manual correction)*:

- **Readiness-Aware Projection & Fallback Rule**: Persisted readiness state (`isReady = (readyAt != null && readyVersion == readinessVersion)`) acts strictly as an evaluation input alongside actual `ShipmentItem` quantities without adding any new statuses or altering frozen definitions.
  - `READY_TO_DISPATCH` is projected **only** at Priority 4 when **both** Priority 4 conditions (`SUM(allocatedQty) > SUM(cancelledQty)` per Priority 1, `SUM(dispatchedQty) == 0`, and `SUM(packedQty) == SUM(allocatedQty - cancelledQty)`) **and** valid persisted readiness (`readyAt != null && readyVersion == readinessVersion`) hold.
  - Whenever readiness is missing or invalidated (`readyAt == null || readyVersion != readinessVersion`), projection **never** assumes `PACKED`; it evaluates actual `ShipmentItem` quantities top-to-bottom under Priorities 1–14 (`CANCELLED`, `PENDING`, `PARTIALLY_PACKED`, `PACKED`, or Priorities 5–14 dispatched/custody states). Conversely, Priority 1 (`CANCELLED`), Priorities 2–3 (`PENDING`, `PARTIALLY_PACKED`), and Priorities 5–14 (`SUM(dispatchedQty) > 0`) always take strict precedence over Priority 4 regardless of any prior or legacy readiness field values.

| Priority | Condition (All `ShipmentItem`s & Readiness State of `Shipment`) | Derived `Shipment.internalStatus` |
|---|---|---|
| 1 | `SUM(allocatedQty) == SUM(cancelledQty)` | `CANCELLED` |
| 2 | `SUM(dispatchedQty) == 0` and `SUM(packedQty) == 0` | `PENDING` |
| 3 | `SUM(dispatchedQty) == 0` and `0 < SUM(packedQty) < SUM(allocatedQty - cancelledQty)` | `PARTIALLY_PACKED` |
| 4 | `SUM(dispatchedQty) == 0` and `SUM(packedQty) == SUM(allocatedQty - cancelledQty)` | `READY_TO_DISPATCH` if `readyAt != null && readyVersion == readinessVersion`; otherwise `PACKED` *(AWB/label presence never triggers readiness)* |
| 5 | `SUM(dispatchedQty) > 0` and `SUM(remainingUndispatchedQty) > 0` | `PARTIALLY_DISPATCHED` *(never `DELIVERED` or `RTO_DELIVERED`)* |
| 6 | `SUM(remainingUndispatchedQty) == 0` and `SUM(deliveredQty) == SUM(dispatchedQty)` | `DELIVERED` |
| 7 | `SUM(remainingUndispatchedQty) == 0` and `SUM(rtoReceivedQty) == SUM(dispatchedQty)` | `RTO_DELIVERED` |
| 8 | `SUM(remainingUndispatchedQty) == 0` and `SUM(deliveredQty) > 0` and `SUM(rtoInitiatedQty) > 0` and `SUM(inTransitQty + deliveryFailedQty) == 0` and `SUM(rtoReceivedQty) == SUM(rtoInitiatedQty)` | `MIXED_DELIVERED_AND_RTO` |
| 9 | `SUM(remainingUndispatchedQty) == 0` and `SUM(rtoInitiatedQty) > 0` and (`SUM(rtoReceivedQty) < SUM(rtoInitiatedQty)` or `SUM(inTransitQty + deliveryFailedQty) > 0`) | `RTO_IN_PROGRESS` |
| 10 | `SUM(remainingUndispatchedQty) == 0` and `SUM(deliveredQty) > 0` and `SUM(rtoInitiatedQty) == 0` and `SUM(inTransitQty + deliveryFailedQty) > 0` | `PARTIALLY_DELIVERED` *(covers delivered + carrier-in-transit/seller-custody AND delivered + failed)* |
| 11 | `SUM(remainingUndispatchedQty) == 0` and `SUM(deliveryFailedQty) > 0` and `SUM(inTransitQty) == 0` and `SUM(deliveredQty + rtoInitiatedQty) == 0` | `DELIVERY_FAILED_AWAITING_RETRY` *(only when all dispatched units are handed over and failed, with zero seller-custody or carrier-in-transit units)* |
| 12 | `SUM(remainingUndispatchedQty) == 0` and `SUM(deliveredQty + deliveryFailedQty + rtoInitiatedQty) == 0` and `SUM(handedOverQty) == 0` | `DISPATCHED` |
| 13 | `SUM(remainingUndispatchedQty) == 0` and `SUM(deliveredQty + deliveryFailedQty + rtoInitiatedQty) == 0` and `0 < SUM(handedOverQty) < SUM(dispatchedQty)` | `PARTIALLY_HANDED_OVER` |
| 14 | `SUM(remainingUndispatchedQty) == 0` and `SUM(inTransitQty) > 0` and `SUM(deliveredQty + rtoInitiatedQty) == 0` | `IN_TRANSIT` *(covers all-handed-over transit AND mixed carrier-in-transit / seller-custody + failed without delivery/RTO)* |

- **Worked Pre-Dispatch & Readiness Fallback Examples**:
  1. *All items cancelled*: `allocated = 4, cancelled = 4, packed = 0, dispatched = 0` (even if readiness was previously set and invalidated or never cleared) -> Matches **#1 -> `CANCELLED`** (`READY_TO_DISPATCH` is never returned because Priority 1 precedes Priority 4).
  2. *Fully packed with valid readiness*: `allocated = 4, cancelled = 0, packed = 4, dispatched = 0`, `readyAt != null && readyVersion == readinessVersion` -> Fails #1–#3, matches **#4 (valid readiness) -> `READY_TO_DISPATCH`**.
  3. *Readiness invalidated after partial unpack*: Same shipment unpacked from `4` to `2` (`0 < packed = 2 < allocated - cancelled = 4, dispatched = 0`; readiness invalidated `readinessVersion += 1, readyVersion = null, readyAt = null`) -> Matches **#3 -> `PARTIALLY_PACKED`** (projection evaluates actual `ShipmentItem` quantities rather than assuming `PACKED`).
  4. *Readiness invalidated when packed drops to zero*: Full unpack (`packed = 0, dispatched = 0, allocated - cancelled = 4`; readiness invalidated) -> Matches **#2 -> `PENDING`**.
  5. *Readiness invalidated with full packing intact*: Either an allocation/item change updates `allocated = 6` alongside immediate `packed = 6` (`dispatched = 0`, `readinessVersion += 1, readyVersion = null, readyAt = null`) OR full pre-handover reversal (§7.3) returns `dispatched = 0` with `packed = 4 == allocated - cancelled = 4` and invalidated readiness -> Fails #1–#3, matches **#4 (readiness absent/stale) -> `PACKED`**.
  6. *Dispatched (`SUM(dispatchedQty) > 0`) regardless of readiness state*: Partial dispatch (`allocated = 4, packed = 4, dispatched = 2, remainingUndispatched = 2`, valid readiness still present on `Shipment`) -> Matches **#5 -> `PARTIALLY_DISPATCHED`**; full dispatch delivered (`allocated = 4, packed = 4, dispatched = 4, remainingUndispatched = 0, handedOver = 4, delivered = 4`, whether readiness is cleared or legacy) -> Matches **#6 -> `DELIVERED`** (Priorities 5–14 supersede Priority 4 whenever `SUM(dispatchedQty) > 0`).

- **Worked Delivery & Custody Precedence Examples** *(assuming `remainingUndispatchedQty == 0` unless stated)*:
  1. *Some in transit, some failed*: 10 dispatched (`handedOver=10, carrierInTransit=6, sellerCustody=0, inTransit=6, deliveryFailed=4, delivered=0, rtoInitiated=0`) -> Fails #11 (`inTransit != 0`), matches **#14 -> `IN_TRANSIT`** (never misclassified as `DELIVERY_FAILED_AWAITING_RETRY`).
  2. *Some delivered, some failed, none in transit*: 10 dispatched (`delivered=7, deliveryFailed=3, inTransit=0, rtoInitiated=0`) -> Matches **#10 -> `PARTIALLY_DELIVERED`** (evaluated before #11).
  3. *All dispatched units failed, none in transit*: 10 dispatched (`deliveryFailed=10, inTransit=0, delivered=0, rtoInitiated=0`) -> Matches **#11 -> `DELIVERY_FAILED_AWAITING_RETRY`**.
  4. *Some delivered, remaining in transit*: 10 dispatched (`delivered=4, inTransit=6, deliveryFailed=0, rtoInitiated=0`) -> Matches **#10 -> `PARTIALLY_DELIVERED`**.
  5. *Multiple dispatch batches with mixed outcomes*:
     - Case A (undispatched remains): 10 allocated (`D1=6` all delivered, `4` undispatched) -> Matches **#5 -> `PARTIALLY_DISPATCHED`**.
     - Case B (all dispatched, mixed delivery + RTO resolved): `D1=5` (4 delivered, 1 RTO received), `D2=5` (2 delivered, 3 RTO received) -> Totals: `delivered=6, rtoInitiated=4, rtoReceived=4, inTransit=0, deliveryFailed=0` -> Matches **#8 -> `MIXED_DELIVERED_AND_RTO`**.

---

## 8. Returns, RTO & Multi-Source `ReturnInspection` Cost Allocation

### 8.1 Separate CIR & RTO Eligibility (PROPOSED — `MVP OPTIONAL / Phase 3.5`)
Lock `OrderItem` (`FOR UPDATE`). Count only `ReturnItem`s where `ReturnRequest.status NOT IN ('CANCELLED', 'REJECTED')`:
- **CIR Eligible**: $\sum \text{deliveredQty} - \sum_{\text{active CIR}} \text{expectedQty}$.
- **RTO Eligible**: $\sum \text{rtoInitiatedQty} - \sum_{\text{active RTO}} \text{expectedQty}$.

### 8.2 Multi-Source `ReturnInspection` Cost Allocation & Reversal (PROPOSED)
- **Field & Enums**:
  - `ReturnInspection.disposition`: **Required (non-null)** enum `ReturnInspectionDisposition` = `RESTOCK | MARK_DAMAGED | CLAIM_REJECTED`.
  - `ReturnInspection.status`: Enum `ReturnInspectionStatus` = `ACTIVE | REVERSED`. Completed `ACTIVE` rows are immutable; corrections use **full-row reversal** (`REVERSED`) + new `ACTIVE` row.
- **Multi-Source Cost Provenance (`ReturnInspection.costAllocationsJson`)**:
  Replaces the scalar `shipmentDispatchItemId` FK so one inspection can span multiple `ShipmentDispatchItem` batches:
  ```json
  [
    { "shipmentDispatchItemId": "BatchA", "workspaceId": "WS1", "orderItemId": "OI1", "allocatedQty": 1, "unitCostSnapshot": "100.00", "attributedCostTotal": "100.00", "allocationSeq": 0, "dispatchEventId": "EV1" },
    { "shipmentDispatchItemId": "BatchB", "workspaceId": "WS1", "orderItemId": "OI1", "allocatedQty": 3, "unitCostSnapshot": "150.00", "attributedCostTotal": "450.00", "allocationSeq": 1, "dispatchEventId": "EV2" }
  ]
  ```
  - **Validation**: Under `FOR UPDATE` on `OrderItem`, `ReturnItem`, and `ShipmentDispatchItem`s: every `shipmentDispatchItemId` must belong to the same `workspaceId` & `orderItemId` (`entryType = DISPATCH`), `SUM(allocatedQty) === inspectedQty`, `allocatedQty <= availableAttrQty(d)` (`dispatchQty - REVERSAL - ACTIVE ReturnInspection allocations`), and `costTotal = SUM(attributedCostTotal)`. Fallback (`costSource = FALLBACK_ESTIMATED_COST`, `costAllocationsJson = []`, `costTotal = ROUND(inspectedQty * OrderItem.estimatedUnitCostSnapshot, 2, HALF_UP)`) applies only when no dispatch provenance exists.
  - **Conservation & Per-Outcome Effects**: `inspectedQty > 0`; $\sum_{\text{ACTIVE } ReturnInspection} \text{inspectedQty} \le \text{ReturnItem.receivedQty}$.
    - `RESTOCK`: `restockedQty += qty`, `InventoryMovement(ON_HAND +qty)`, credits `RestockedGoodUnitsCost`.
    - `MARK_DAMAGED`: `damagedQty += qty`, `InventoryMovement(ON_HAND +qty)` + `InventoryMovement(DAMAGED +qty)`, counts in `Return-Related Loss`.
    - `CLAIM_REJECTED`: `rejectedQty += qty`, **0** `InventoryMovement`, counts in `Return-Related Loss`.
  - **Full-Row Reversal**: Marking `ReturnInspection.status = REVERSED` restores exact `allocatedQty` per `shipmentDispatchItemId` from `costAllocationsJson`, appends compensating `InventoryMovement`s, and decrements `ReturnItem.restockedQty`/`damagedQty`/`rejectedQty`.

---

## 9. Financial Sign Conventions, Status Filtering & Margin Formulas

- **`FinancialTransaction.amount` (`Decimal(12,2)` INR)**: Credits (`+`: `ORDER_SALE`, `COMPENSATION`, `+ADJUSTMENT`); Deductions (`-`: `COMMISSION`, `CLOSING_FEE`, `SHIPPING_FEE`, `REVERSE_SHIPPING_FEE`, `REFUND_DEDUCTION`, `RTO_DEDUCTION`, `PENALTY`, `TAX_TCS_TDS`, `-ADJUSTMENT`).
- **Status Inclusion**: Include only `POSTED` / `SETTLED` `FinancialTransaction`s (exclude `PENDING`, `DUPLICATE`, `VOID`; `REVERSED` entries net out via compensating rows).
- **Double-Counting Prevention**: `RefundTransaction` (Phase 3.5) and `FinancialTransaction(REFUND_DEDUCTION)` (Phase 3.6) are reconciliation-linked via `externalRefundId`/`orderId`, never subtracted twice.
- **Four Distinct Metrics**:
  1. **Estimated Margin (MVP)**: `Gross Order Value (non-cancelled, discounts netted) - SUM(OrderItem.estimatedUnitCostSnapshot * nonCancelledQty)` (**Estimate**).
  2. **Net Marketplace Settlement (Phase 3.6)**: `SUM(POSTED FinancialTransaction.amount)`.
  3. **Realized / Finalized Margin (Phase 3.6+)**: `Net Marketplace Settlement - (finalProductCost - RestockedGoodUnitsCost)` (`RestockedGoodUnitsCost = SUM(ACTIVE ReturnInspection[RESTOCK].costTotal)`).
  4. **Actual Bank Payout (Phase 3.6)**: `BankPayout.amountReceived`.
- **COD**: `Order.codCollectionStatus` (`NOT_APPLICABLE | UNVERIFIED | PARTIALLY_COLLECTED | COLLECTED`). Unverified COD is excluded from collected revenue and refund eligibility (`0`).

---

## 10. Settlement & Bank Reconciliation Balances (`FUTURE / Phase 3.6`)

- `SettlementBatch`: `expectedPayableAmount`, `allocatedAmount = SUM(ACTIVE matches)`, `reversedAllocationAmount = SUM(REVERSED)`, `unallocatedBalance = expectedPayableAmount - allocatedAmount >= 0`.
- `BankPayout`: `amountReceived`, `allocatedAmount = SUM(ACTIVE matches)`, `reversedAllocationAmount = SUM(REVERSED)`, `unallocatedBalance = amountReceived - allocatedAmount >= 0`.
- `BankReconciliationMatch` (`@@unique([settlementBatchId, bankPayoutId, allocationSequence])`, `status = ACTIVE | REVERSED`) locks both sides `FOR UPDATE`.

---

## 11. PostgreSQL Job Leasing & OAuth Refresh Persistence Fencing

- **Job Fencing**: Heartbeat, completion, and failure updates verify `WHERE id = $1 AND "lockedBy" = $2 AND "leaseGeneration" = $3 AND status = 'RUNNING' AND "leaseExpiresAt" > NOW()`.
- **OAuth Refresh Persistence (7-Step Atomic Transaction after External HTTP)**:
  1. `BEGIN`.
  2. Conditionally lock/update `MarketplaceAccount` where `id = $2 AND "tokenRefreshLockOwner" = $1 AND "tokenRefreshGeneration" = $3 AND "tokenRefreshExpiresAt" > NOW()`.
  3. Require `1` matching row.
  4. If `0` rows match, `ROLLBACK` immediately before touching `MarketplaceCredential`.
  5. Deactivate old `MarketplaceCredential` (`isActive = false`) and insert new active `MarketplaceCredential`.
  6. Clear `tokenRefreshLockOwner = NULL` in the same transaction.
  7. `COMMIT`.

---

## 12. Webhook Security (SNS vs. SQS) & Null-Safe Deduplication

- **Infrastructure-Level (SQS)**: AWS IAM credentials, SQS Queue Policy restricting `sns:Publish` / SP-API principal, TLS transport.
- **Application-Level (Direct SNS HTTP/S & SNS-over-SQS)**: Parse `SigningCertURL` with `new URL(...)`: `https:` only, no username/password, default port 443, no fragment, `hostname` matching `^sns\.[a-z0-9-]+\.amazonaws\.com$` and allowed AWS region (`eu-west-1`), `pathname` matching `^/SimpleNotificationService-[0-9a-f]{32}\.pem$`, `redirect: "error"`, `3000ms` timeout, `64 KB` max, X.509 PEM validation, bounded in-memory cert cache (64 entries, 1h TTL), cryptographic signature verification. Direct SQS messages (not SNS-wrapped) rely on Infrastructure-Level IAM/Queue Policy + TLS. Flipkart webhooks verify constant-time HMAC-SHA256.
- **Replay & Dedup**: Provider-specific replay tolerance (15-min SNS `Timestamp`; SQS delivery semantics). Amazon SQS `MessageId` is **VERIFIED** unique per message; Flipkart `eventId` is **VERIFIED** in payloads (cross-seller uniqueness **UNVERIFIED**); Meesho is **UNVERIFIED**. Unresolved events use `dedupKey = "unmerged:{receivedUuid}"` (`UNRESOLVED_NO_DEDUP`) and never write to tenant tables.

---

## 13. Marketplace Feasibility

- **Flipkart Seller API v3.0** (`https://seller.flipkart.com/api-docs/FMSAPI.html`, **VERIFIED**): **APPROVED first live integration** (exact RPS thresholds **UNVERIFIED**).
- **Amazon India SP-API** (`https://developer-docs.amazon.com/sp-api/`, **VERIFIED**): Restricted Role + RDT + DPP initiated in parallel.
- **Meesho** (`https://supplier.int.meeshogcp.in/learning-hub/lessons/how-to-use-the-supplier-panel`, **UNVERIFIED** API/webhooks): **APPROVED interim CSV/XLSX import/export**.

---

## 14. Final Conceptual ER Diagram (26 Business Entities)

```mermaid
erDiagram
    Workspace ||--|| Warehouse : operates_one
    Workspace ||--o{ MarketplaceAccount : owns
    Workspace ||--o{ Product : manages
    Workspace ||--o{ Order : receives
    Workspace ||--o{ BankPayout : records
    Workspace ||--o{ WebhookEvent : resolves_to
    User ||--o{ InventoryMovement : acts_on
    User ||--o{ ReturnInspection : inspects

    MarketplaceAccount ||--o{ MarketplaceCredential : secures
    MarketplaceAccount ||--o{ MarketplaceListing : hosts
    MarketplaceAccount ||--o{ Order : ingests
    MarketplaceAccount ||--o{ ReturnRequest : receives_returns
    MarketplaceAccount ||--o{ RefundTransaction : issues_refunds
    MarketplaceAccount ||--o{ SettlementBatch : settles
    MarketplaceAccount ||--o{ FinancialTransaction : records
    MarketplaceAccount ||--o{ MarketplaceSyncJob : schedules
    MarketplaceAccount ||--o{ WebhookEvent : receives

    Product ||--o{ ProductVariant : has
    ProductVariant ||--o{ ProductCostHistory : tracks_cost
    ProductVariant ||--o{ MarketplaceListing : maps_to
    ProductVariant ||--o{ InventoryBalance : stocks
    ProductVariant ||--o{ InventoryMovement : logs
    ProductVariant ||--o{ OrderItem : fulfills

    Warehouse ||--o{ InventoryBalance : stores
    Warehouse ||--o{ InventoryMovement : records
    Warehouse ||--o{ InventoryReservation : holds
    Warehouse ||--o{ InventoryShortage : tracks
    Warehouse ||--o{ Shipment : dispatches

    InventoryBalance ||--o{ InventoryReservation : backs

    Order ||--o{ OrderItem : contains
    Order ||--o{ InventoryShortage : flags
    Order ||--o{ Shipment : ships_via
    Order ||--o{ ReturnRequest : initiates
    Order ||--o{ RefundTransaction : refunds
    Order ||--o{ FinancialTransaction : accounts_for

    OrderItem ||--o{ InventoryReservation : reserves
    OrderItem ||--o{ InventoryShortage : short_on
    OrderItem ||--o{ ShipmentItem : allocates
    OrderItem ||--o{ ShipmentDispatchItem : dispatched_cost
    OrderItem ||--o{ ReturnItem : returns

    Shipment ||--o{ ShipmentItem : carries
    Shipment ||--o{ ShipmentDispatchItem : dispatches
    Shipment ||--o{ ReturnRequest : rto_origin
    ShipmentItem ||--o{ ShipmentDispatchItem : split_dispatches
    ShipmentItem ||--o{ ReturnItem : linked_to
    ShipmentDispatchItem ||--o{ ShipmentDispatchItem : reverses

    ReturnRequest ||--o{ ReturnItem : details
    ReturnRequest ||--o{ RefundTransaction : triggers
    ReturnItem ||--o{ ReturnInspection : inspected_by

    SettlementBatch ||--o{ FinancialTransaction : contains
    SettlementBatch ||--o{ BankReconciliationMatch : reconciles
    BankPayout ||--o{ BankReconciliationMatch : matches
```

---

## 15. Complete 26-Entity Tenant Integrity & Relationship Matrix

*(Total Business Entities: **26** = **25** required non-null `workspaceId` (`onDelete: Restrict`) + **1** nullable `workspaceId` (`WebhookEvent`) + **0** global business entities. Existing Phase 2 `User`, `Workspace`, `AuditLog`, `AuthRateLimit` remain auth/platform tables.)*

**Enforcement Classes**: **CFK** (DB Composite FK `(workspaceId, parentId)`), **OPT-CFK** (DB Optional Composite FK), **OFK+APP** (Ordinary FK + Mandatory Transactional Tenant Validation).

| # | Entity | Class | `workspaceId` | Parent Relationships & Protection Layer | Key Unique Constraints |
|---|---|---|---|---|---|
| 1 | `MarketplaceAccount` | **MVP** | Required | `Workspace` (**OFK+APP**) | `(workspaceId, id)`, `(workspaceId, channel, externalSellerId)` |
| 2 | `MarketplaceCredential` | **MVP** | Required | `MarketplaceAccount` (**CFK**) | `(marketplaceAccountId, version)`, partial `isActive=true` |
| 3 | `Warehouse` | **MVP** | Required | `Workspace` (**OFK+APP**) | `(workspaceId, id)`, `(workspaceId)` |
| 4 | `Product` | **MVP** | Required | `Workspace` (**OFK+APP**) | `(workspaceId, id)` |
| 5 | `ProductVariant` | **MVP** | Required | `Product` (**CFK**) | `(workspaceId, id)`, `(workspaceId, internalSku)` |
| 6 | `ProductCostHistory` | **MVP** | Required | `ProductVariant` (**CFK**); `actorId?` -> `User` (**OFK+APP**) | Partial `effectiveTo IS NULL` per variant |
| 7 | `MarketplaceListing` | **MVP** | Required | `MarketplaceAccount` (**CFK**); `productVariantId?` (**OPT-CFK**) | `(marketplaceAccountId, externalSku)` |
| 8 | `InventoryBalance` | **MVP** | Required | `Warehouse` (**CFK**); `ProductVariant` (**CFK**) | `(workspaceId, id)`, `(warehouseId, productVariantId)` |
| 9 | `InventoryMovement` | **MVP** | Required | `Warehouse` (**CFK**); `ProductVariant` (**CFK**); `actorId?` -> `User` (**OFK+APP**) | `(idempotencyKey)` |
| 10 | `InventoryReservation` | **MVP** | Required | `OrderItem` (**CFK**); `InventoryBalance` (**CFK**); `Warehouse` (**CFK**); `ProductVariant` (**CFK**) | `(idempotencyKey)` |
| 11 | `InventoryShortage` | **MVP** | Required | `Order` (**CFK**); `OrderItem` (**CFK**); `Warehouse` (**CFK**); `ProductVariant` (**CFK**) | `(orderItemId)`, `(idempotencyKey)` |
| 12 | `Order` | **MVP** | Required | `MarketplaceAccount` (**CFK**) | `(workspaceId, id)`, `(marketplaceAccountId, externalOrderId)` |
| 13 | `OrderItem` | **MVP** | Required | `Order` (**CFK**); `productVariantId?` (**OPT-CFK**) | `(workspaceId, id)`, `(orderId, externalLineKey)` |
| 14 | `Shipment` | **MVP** | Required | `Order` (**CFK**); `Warehouse` (**CFK**) | `(workspaceId, id)`, partial `(orderId, externalShipmentId)` |
| 15 | `ShipmentItem` | **MVP** | Required | `Shipment` (**CFK**); `OrderItem` (**CFK**) | `(workspaceId, id)`, `(shipmentId, orderItemId)` |
| 16 | `ShipmentDispatchItem` | **MVP** | Required | `Shipment` (**CFK**); `ShipmentItem` (**CFK**); `OrderItem` (**CFK**); `parentDispatchItemId?` (**OPT-CFK**); JSON `reservationAllocationsJson` (**OFK+APP**) | `(workspaceId, id)`, `(idempotencyKey)` |
| 17 | `MarketplaceSyncJob` | **MVP** | Required | `MarketplaceAccount` (**CFK**) | `(idempotencyKey)`, partial active `(marketplaceAccountId, jobType)` |
| 18 | `WebhookEvent` | **MVP** | **Nullable** | `marketplaceAccountId?` -> `MarketplaceAccount` (**OFK+APP**, `SetNull`) | `(dedupKey)`, partial `(marketplaceAccountId, eventType, externalEventId)` |
| 19 | `ReturnRequest` | **OPT / 3.5** | Required | `Order` (**CFK**); `MarketplaceAccount` (**CFK**); `originalShipmentId?` (**OPT-CFK**) | `(workspaceId, id)`, partial `(marketplaceAccountId, externalReturnId)` |
| 20 | `ReturnItem` | **OPT / 3.5** | Required | `ReturnRequest` (**CFK**); `OrderItem` (**CFK**); `shipmentItemId?` (**OPT-CFK**) | `(workspaceId, id)` |
| 21 | `ReturnInspection` | **OPT / 3.5** | Required | `ReturnItem` (**CFK**); `actorId?` -> `User` (**OFK+APP**); JSON `costAllocationsJson` -> `ShipmentDispatchItem` (**OFK+APP**) | `(idempotencyKey)` |
| 22 | `RefundTransaction` | **OPT / 3.5** | Required | `Order` (**CFK**); `MarketplaceAccount` (**CFK**); `returnRequestId?` (**OPT-CFK**) | `(idempotencyKey)`, partial `(marketplaceAccountId, externalRefundId)` |
| 23 | `SettlementBatch` | **FUT / 3.6** | Required | `MarketplaceAccount` (**CFK**) | `(workspaceId, id)`, `(marketplaceAccountId, externalSettlementId)` |
| 24 | `FinancialTransaction` | **FUT / 3.6** | Required | `MarketplaceAccount` (**CFK**); `settlementBatchId?` (**OPT-CFK**); `orderId?` (**OPT-CFK**) | `(idempotencyKey)`, partial `(marketplaceAccountId, externalTransactionId)` |
| 25 | `BankPayout` | **FUT / 3.6** | Required | `Workspace` (**OFK+APP**) | `(workspaceId, id)`, `(workspaceId, utrNumber)` |
| 26 | `BankReconciliationMatch` | **FUT / 3.6** | Required | `SettlementBatch` (**CFK**); `BankPayout` (**CFK**) | `(settlementBatchId, bankPayoutId, allocationSequence)` |

---

## 16. Prisma vs. PostgreSQL Implementation Notes

1. **Prisma-Native**: `@id`, `@@unique`, composite `@@unique([workspaceId, id])`, composite FKs `(workspaceId, parentId)`, `onDelete: Restrict`, `@@index`, `InventoryBalance` zero-initialized defaults (`@default(0)` on `onHandQty`, `damagedQty`, `reservedQty`, `safetyStockQty`), and Phase 3.2 `AuditLog` additions (`idempotencyKey String? @unique` + `@@index([workspaceId, resource, resourceId])` — generating `"AuditLog_idempotencyKey_key"` natively with zero duplicate partial index).
2. **PostgreSQL Raw SQL Migration Constraints**:
   - **Partial Unique Indexes**: `MarketplaceCredential(isActive=true)`, `ProductCostHistory(effectiveTo IS NULL)`, `MarketplaceSyncJob(QUEUED/RUNNING)`, nullable external IDs (`Shipment`, `ReturnRequest`, `RefundTransaction`, `FinancialTransaction`, `MarketplaceListing`, resolved `WebhookEvent`). *(Not `AuditLog.idempotencyKey`, which uses Prisma `@unique`.)*
   - **`CHECK` Constraints**: `InventoryBalance` (`onHandQty >= 0`, `damagedQty >= 0`, `reservedQty >= 0`, `safetyStockQty >= 0`, `damagedQty <= onHandQty`), `InventoryReservation` (`releasedQty + consumedQty <= reservedQty`), `Shipment` *(future F.8 schema delta: `readinessVersion >= 0` and `(readyAt IS NULL AND readyVersion IS NULL) OR (readyAt IS NOT NULL AND readyVersion IS NOT NULL)`)*, `ShipmentItem` (`packedQty <= allocatedQty - cancelledQty`, `dispatchedQty <= packedQty`, `handedOverQty <= dispatchedQty`, `cancelledQty <= allocatedQty - dispatchedQty`, `deliveredQty + deliveryFailedQty + rtoInitiatedQty <= handedOverQty`, `rtoReceivedQty <= rtoInitiatedQty`), `ShipmentDispatchItem` (`dispatchQty > 0`), `ReturnItem` (`restockedQty + damagedQty + rejectedQty <= receivedQty`), `ReturnInspection` (`inspectedQty > 0`).
   - **Row-Level Locking**: `SELECT ... FOR UPDATE` and `SELECT ... FOR UPDATE SKIP LOCKED` via `prisma.$queryRaw`.
3. **Application-Level Transactional Rules**: Mandatory atomic `InventoryMovement` + `InventoryBalance` updates (never mutating balances without movements), non-destructive ledger reconciliation, Shipment readiness versioned state (`readyAt != null && readyVersion == readinessVersion` required on first dispatch, atomic invalidation `readinessVersion += 1, readyVersion = null, readyAt = null` on packing/allocation/composition/cancellation/full pre-handover reversal without no-op bumps, §7.6 Priority 4 fallback evaluating actual `ShipmentItem` quantities across Priorities 1–14 without assuming `PACKED`, backfill `readinessVersion=0, readyVersion=null, readyAt=null`), unified global Batch 3–5 lock-order policy (`InventoryBalance (productVariantId ASC) -> Order (id ASC) -> InventoryShortage (detectedAt ASC, id ASC) -> OrderItem (id ASC) -> InventoryReservation (createdAt ASC, id ASC) -> Shipment (id ASC) -> ShipmentItem (id ASC) -> ShipmentDispatchItem (id ASC) -> AuditLog (targetAuditLogId ASC)` covering Batch 3, Batch 4, and Batch 5 #2–#8 including implicit `UPDATE "Shipment"` and FK locks—as an implementation constraint requiring real PostgreSQL concurrency verification across the 6 scenario classes in §7.0 #15–#20 rather than proof of deadlock freedom), aggregate caps (`ShipmentItem` sum `<= OrderItem.quantity`, `ShipmentItem.dispatchedQty == SUM(DISPATCH) - SUM(REVERSAL)`, `ShipmentItem.handedOverQty == SUM(effectiveHandedOver(d))`, `ShipmentItem` outcome reconciliation to per-dispatch `AuditLog` history, `0 <= deliveredQty(d) + deliveryFailedQty(d) + rtoInitiatedQty(d) <= effectiveHandedOver(d) <= unreversedQty(d)`, `IN_TRANSIT` delivery/failure/RTO gated by `carrierInTransitQty(d)`, `DELIVERY_CORRECTED` deterministic lock order `Shipment -> ShipmentItem -> d -> targetAuditLogId` with cumulative cap `0 < q <= remainingCorrectableQty(targetAuditLogId)` and explicit `correctionDestination` (`CARRIER_IN_TRANSIT | RTO_INITIATED`), `CARRIER_RETURN_TO_SELLER` / negative `CARRIER_HANDOVER_CORRECTED` bounded by `carrierInTransitQty(d)` with `HANDOVER_CONFLICT_REVIEW_REQUIRED` fail-closed logging, `ShipmentDispatchItem` reversal `<= maxReversible(d)` using per-dispatch custody & outcomes only, CIR/RTO caps, `ReturnInspection` `costAllocationsJson` FIFO attribution & conservation, `BankReconciliationMatch` caps, `ORDER BY productVariantId ASC` lock ordering, `AuditLog.idempotencyKey` `P2002` `error.meta.target` check).

---

## 17. Approved Implementation Roadmap

- **Phase 3.1I**: Controlled F.8 shipment-readiness revision *(superseded by Phase 3.1J clarification)*.
- **Phase 3.1J**: Controlled clarification reconciling Batch 3–5 global lock ordering (explicit `FOR UPDATE` + implicit FK/`UPDATE` alignment + mandatory real-PostgreSQL concurrency verification) and §7.6 readiness-aware status projection fallback *(preserving underlying F.8 readiness and Phase 3.1 domain freeze; awaiting final review and separate implementation/schema authorization)*.
- **Phase 3.2**: **MVP Database & Core Domain Services** (18 `MVP REQUIRED` entities + `AuditLog` idempotency/resource indexes + raw SQL constraints + `CatalogService`, `InventoryService`, `OrderService`, `ShipmentService` + unit/isolation tests).
- **Phase 3.3**: **Connection & Credential Security Foundation** (AES-256-GCM vault, `MarketplaceSyncJob` fenced `SKIP LOCKED` runner, secured cron, `/integrations/*` UI).
- **Phase 3.4**: **Flipkart Seller API v3 Adapter & Core Ops** (`FlipkartAdapter` + `/products`, `/inventory`, `/orders`, `/fulfilment/shipments` + optional Meesho CSV/XLSX import).
- **Phase 3.5**: **Returns, RTO & QC** (4 `MVP OPTIONAL` entities + `/returns/*` UI).
- **Phase 3.6**: **Settlement Ledger & Bank Reconciliation** (4 `FUTURE` entities + `/finance/*` UI).
- **Phase 3.7**: **Amazon SP-API, Reporting & Scaling** (post-RDT/DPP approval, `/reports/*`, evaluate `apps/worker` + Redis/BullMQ only if workload requires).

---

## 18. Official Sources (Accessed: 2026-12-01)

1. **Flipkart Seller API Documentation (v3.0)**: `https://seller.flipkart.com/api-docs/FMSAPI.html`
2. **Amazon Selling Partner API (SP-API) Documentation**: `https://developer-docs.amazon.com/sp-api/`
3. **Meesho Supplier Learning Hub**: `https://supplier.int.meeshogcp.in/learning-hub/lessons/how-to-use-the-supplier-panel`
4. **Competitors**: Wisdom OMS (`https://wisdom.marothiatechs.com/oms/landing/landing-features`), OMSGuru (`https://www.omsguru.com/`), Unicommerce (`https://unicommerce.com/`), EasyEcom (`https://www.easyecom.io/`).
5. **Project Baseline**: `PROJECT_MASTER_CONTEXT.md` (v2.5.2, 2026-11-05) & `packages/database/prisma/schema.prisma`.

---

## 19. Final Domain Freeze Readiness Assessment

- **Corrected & Internally Consistent**: All Phase 3.1H issues, the controlled Phase 3.1I F.8 shipment-readiness revision (dedicated `Shipment` fields `readinessVersion`, `readyVersion`, `readyAt`, explicit `markShipmentReadyToDispatch`, atomic invalidation, first-dispatch readiness gate vs subsequent `PARTIALLY_DISPATCHED`, no-duplicate-actor audit rules, and future migration backfill rules), and the Phase 3.1J controlled clarification (unified global Batch 3–5 `FOR UPDATE` + implicit FK/`UPDATE` lock-order policy including Batch 5 #2–#8 `Shipment -> ShipmentItem -> ShipmentDispatchItem`, §7.6 readiness-aware Priority 1–14 fallback with 6 pre-dispatch/readiness examples without inventing statuses, and 20 mandatory Batch 4/5 verification & real-PostgreSQL concurrency scenarios) are integrated cleanly across §7.0, §7.2, §7.3, §7.4, §7.6, and §16 while preserving all frozen entity/custody/outcome contracts unchanged.
- **Still Unverified External API Facts**: Exact Flipkart Seller API RPS thresholds, cross-seller global uniqueness of Flipkart webhook `eventId`, and Meesho official third-party API/webhook availability.
- **Technical Blockers & Open Implementation Caveats**: None for finalizing Phase 3.1J into the specification (the Phase 3.1I Batch 5 lock-order discrepancy is reconciled across §7.0, §7.2, §7.4, and §16). Remaining mandatory implementation prerequisites prior to Batch 4/5 sign-off: (1) Batch 4 schema migration must add the conceptual F.8 `Shipment` fields, `CHECK` constraints, and zero-initialized backfill before implementing `ShipmentService`; and (2) the unified global lock order is an implementation constraint rather than proof of deadlock freedom, so Batch 4 and Batch 5 transaction implementations MUST pass real PostgreSQL concurrency tests covering all 6 concurrency scenario categories (`§7.0` #15–#20).

**Readiness Status**: `PHASE 3.1J CLARIFICATION COMPLETE — READY FOR REVIEW` *(Documentation clarification only; Batch 4/5 implementation and schema/migration changes remain NOT IMPLEMENTED and NOT AUTHORIZED.)*
