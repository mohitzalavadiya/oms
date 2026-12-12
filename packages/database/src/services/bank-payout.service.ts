import {
  type BankPayout,
  type BankReconciliationMatch,
  type MarketplaceAccount,
  type SettlementBatch,
} from "@prisma/client";
import {
  PHASE_3_6_AUDIT_ACTIONS,
  SETTLEMENT_STORAGE_BUCKET,
  SETTLEMENT_SUPPORTED_CURRENCY,
  allocateBankPayoutInputSchema,
  attachBankPayoutEvidenceInputSchema,
  parseSignedInrToPaise,
  recordBankPayoutInputSchema,
  reverseBankReconciliationMatchInputSchema,
  verifyBankPayoutInputSchema,
  type AllocateBankPayoutInput,
  type AttachBankPayoutEvidenceInput,
  type RecordBankPayoutInput,
  type ReverseBankReconciliationMatchInput,
  type VerifyBankPayoutInput,
} from "@oms/shared";
import { prisma } from "../client";
import { IdempotencyConflictError } from "../transactions/idempotency";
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
import { paiseToDecimal, toPaise } from "./refund.service";
import {
  createDefaultSupabaseSettlementStorage,
  type SettlementStorageAdapter,
} from "./settlement-import.service";

export function normalizeUtrNumber(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

export interface RecordBankPayoutResult {
  idempotent: boolean;
  payout: BankPayout;
}

export async function recordBankPayout(
  ctx: TenantContext,
  input: RecordBankPayoutInput
): Promise<RecordBankPayoutResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(recordBankPayoutInputSchema, input);
  const utrNormalized = normalizeUtrNumber(dto.utrNumber);
  if (utrNormalized.length < 6) {
    throw new DomainValidationError("utrNumber must be at least 6 non-whitespace characters");
  }
  const amountPaise = parseSignedInrToPaise(dto.amountReceived, "amountReceived");
  if (amountPaise <= 0) {
    throw new DomainValidationError("amountReceived must be greater than zero");
  }
  const amountDec = paiseToDecimal(amountPaise);
  const receivedAt = new Date(dto.receivedAt);

  try {
    let inTxIdempotent = false;
    const payout = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;

        // §10 Lock Order: MarketplaceAccount
        const accts = await tx.$queryRaw<MarketplaceAccount[]>`
          SELECT * FROM "MarketplaceAccount"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.marketplaceAccountId}
          FOR UPDATE
        `;
        const acct = accts[0];
        if (!acct) {
          throw new DomainNotFoundError(
            "MarketplaceAccount not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        const existingByKey = await tx.bankPayout.findUnique({
          where: {
            workspaceId_idempotencyKey: {
              workspaceId: tenantCtx.workspaceId,
              idempotencyKey: dto.idempotencyKey,
            },
          },
        });
        if (existingByKey) {
          if (
            existingByKey.marketplaceAccountId !== acct.id ||
            existingByKey.utrNumber !== utrNormalized ||
            toPaise(existingByKey.amountReceived) !== amountPaise
          ) {
            throw new IdempotencyConflictError(
              "AUDIT_LOG",
              "BankPayout idempotencyKey already used with a different payload"
            );
          }
          inTxIdempotent = true;
          return existingByKey;
        }

        const existingByUtr = await tx.bankPayout.findUnique({
          where: {
            workspaceId_utrNumber: {
              workspaceId: tenantCtx.workspaceId,
              utrNumber: utrNormalized,
            },
          },
        });
        if (existingByUtr) {
          throw new DomainConflictError(
            `UTR ${utrNormalized} is already recorded in this workspace`,
            "DUPLICATE_UTR_NUMBER"
          );
        }

        const created = await tx.bankPayout.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: acct.id,
            utrNumber: utrNormalized,
            bankAccountLast4: dto.bankAccountLast4 ?? null,
            amountReceived: amountDec,
            currency: SETTLEMENT_SUPPORTED_CURRENCY,
            receivedAt,
            verificationLevel: "SELLER_REPORTED",
            notes: dto.notes ?? null,
            idempotencyKey: dto.idempotencyKey,
            createdById: tenantCtx.actorId,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.BANK_PAYOUT_RECORDED,
          resource: "BankPayout",
          resourceId: created.id,
          idempotencyKey: `sett:payout:rec:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            marketplaceAccountId: acct.id,
            utrNumber: utrNormalized,
            amountReceived: amountDec.toString(),
            verificationLevel: "SELLER_REPORTED",
          },
        });

        return created;
      })
    );
    return { idempotent: inTxIdempotent, payout };
  } catch (err) {
    translateServiceError(err);
  }
}

export async function attachBankPayoutEvidence(
  ctx: TenantContext,
  input: AttachBankPayoutEvidenceInput,
  storageAdapter: SettlementStorageAdapter = createDefaultSupabaseSettlementStorage()
): Promise<BankPayout> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(attachBankPayoutEvidenceInputSchema, input);

  if (dto.evidenceBucket !== SETTLEMENT_STORAGE_BUCKET) {
    throw new DomainValidationError(
      `Unsupported evidence bucket; expected ${SETTLEMENT_STORAGE_BUCKET}`,
      "UNSUPPORTED_EVIDENCE_BUCKET"
    );
  }
  const expectedPrefix = `${tenantCtx.workspaceId}/payouts/`;
  if (
    !dto.evidencePath.startsWith(expectedPrefix) ||
    dto.evidencePath.includes("..")
  ) {
    throw new DomainValidationError(
      "Evidence path must be scoped to workspace payouts prefix",
      "INVALID_EVIDENCE_PATH"
    );
  }
  if (!storageAdapter.downloadObject) {
    throw new DomainValidationError(
      "Storage download verification is unavailable",
      "SETTLEMENT_STORAGE_UNAVAILABLE"
    );
  }
  // Fail closed unless the private Storage object actually exists and is readable.
  const objBytes = await storageAdapter.downloadObject({
    bucket: dto.evidenceBucket,
    path: dto.evidencePath,
  });
  if (objBytes.byteLength === 0) {
    throw new DomainValidationError(
      "Uploaded payout evidence object is empty",
      "EMPTY_EVIDENCE_OBJECT"
    );
  }

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<BankPayout[]>`
          SELECT * FROM "BankPayout"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.bankPayoutId}
          FOR UPDATE
        `;
        const payout = rows[0];
        if (!payout) {
          throw new DomainNotFoundError("BankPayout not found in workspace", "BANK_PAYOUT_NOT_FOUND");
        }
        if (
          payout.verificationLevel === "EVIDENCE_ATTACHED" &&
          payout.evidenceBucket === dto.evidenceBucket &&
          payout.evidencePath === dto.evidencePath
        ) {
          return payout;
        }
        if (payout.verificationLevel === "BANK_VERIFIED") {
          throw new DomainConflictError(
            "Cannot replace evidence on a BANK_VERIFIED payout",
            "BANK_PAYOUT_ALREADY_VERIFIED"
          );
        }

        const updated = await tx.bankPayout.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: payout.id } },
          data: {
            evidenceBucket: dto.evidenceBucket,
            evidencePath: dto.evidencePath,
            verificationLevel: "EVIDENCE_ATTACHED",
            notes: dto.evidenceNotes ?? payout.notes,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.BANK_PAYOUT_EVIDENCE_ATTACHED,
          resource: "BankPayout",
          resourceId: updated.id,
          idempotencyKey: `sett:payout:ev:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            evidenceBucket: dto.evidenceBucket,
            evidencePath: dto.evidencePath,
            verificationLevel: "EVIDENCE_ATTACHED",
          },
        });

        return updated;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function verifyBankPayout(
  ctx: TenantContext,
  input: VerifyBankPayoutInput
): Promise<BankPayout> {
  requireServiceTenantContext(ctx);
  await validateServiceDto(verifyBankPayoutInputSchema, input);
  // Fail closed: no independent bank-statement/API verification integration exists in this release,
  // and a BUSINESS_OWNER must never self-promote a payout to BANK_VERIFIED.
  throw new DomainConflictError(
    "Independent bank verification is unavailable; seller-entered payouts cannot be self-verified as BANK_VERIFIED",
    "INDEPENDENT_BANK_VERIFICATION_REQUIRED"
  );
}

export interface AllocateBankPayoutResult {
  idempotent: boolean;
  matches: BankReconciliationMatch[];
}

export async function allocateBankPayout(
  ctx: TenantContext,
  input: AllocateBankPayoutInput
): Promise<AllocateBankPayoutResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(allocateBankPayoutInputSchema, input);

  const normalizedAllocs = dto.allocations.map((a) => ({
    settlementBatchId: a.settlementBatchId,
    matchedPaise: parseSignedInrToPaise(a.matchedAmount, "matchedAmount"),
  }));
  for (const a of normalizedAllocs) {
    if (a.matchedPaise <= 0) {
      throw new DomainValidationError("matchedAmount must be greater than zero");
    }
  }
  const batchIds = Array.from(new Set(normalizedAllocs.map((a) => a.settlementBatchId))).sort();

  try {
    let inTxIdempotent = false;
    const matches = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;

        // Idempotent replay check
        const existingMatches = await tx.bankReconciliationMatch.findMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            idempotencyKey: {
              startsWith: `${dto.idempotencyKey}:`,
            },
          },
          orderBy: { allocationSequence: "asc" },
        });
        if (existingMatches.length > 0) {
          inTxIdempotent = true;
          return existingMatches;
        }

        // §10 Lock Order: SettlementBatch (id ASC) -> BankPayout (id ASC) -> BankReconciliationMatch (id ASC)
        const lockedBatches = await tx.$queryRaw<SettlementBatch[]>`
          SELECT * FROM "SettlementBatch"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ANY(${batchIds}::text[])
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        if (lockedBatches.length !== batchIds.length) {
          throw new DomainNotFoundError(
            "One or more SettlementBatches not found in workspace",
            "SETTLEMENT_BATCH_NOT_FOUND"
          );
        }
        const batchMap = new Map(lockedBatches.map((b) => [b.id, b]));

        const payouts = await tx.$queryRaw<BankPayout[]>`
          SELECT * FROM "BankPayout"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.bankPayoutId}
          FOR UPDATE
        `;
        const payout = payouts[0];
        if (!payout) {
          throw new DomainNotFoundError("BankPayout not found in workspace", "BANK_PAYOUT_NOT_FOUND");
        }

        // Lock existing active matches for payout and batches
        const existingPayoutMatches = await tx.$queryRaw<BankReconciliationMatch[]>`
          SELECT * FROM "BankReconciliationMatch"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND ("bankPayoutId" = ${payout.id} OR "settlementBatchId" = ANY(${batchIds}::text[]))
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        const payoutUsedPaise = existingPayoutMatches
          .filter((m) => m.bankPayoutId === payout.id && m.status === "ACTIVE")
          .reduce((acc, m) => acc + toPaise(m.matchedAmount), 0);
        const totalRequestedPaise = normalizedAllocs.reduce((acc, a) => acc + a.matchedPaise, 0);
        const payoutReceivedPaise = toPaise(payout.amountReceived);
        if (payoutUsedPaise + totalRequestedPaise > payoutReceivedPaise) {
          throw new DomainConflictError(
            "Requested allocations exceed remaining unallocated BankPayout amount",
            "PAYOUT_ALLOCATION_EXCEEDS_RECEIVED"
          );
        }

        const batchUsedMap = new Map<string, number>();
        const maxSeqMap = new Map<string, number>();
        for (const m of existingPayoutMatches) {
          if (m.status === "ACTIVE") {
            batchUsedMap.set(
              m.settlementBatchId,
              (batchUsedMap.get(m.settlementBatchId) ?? 0) + toPaise(m.matchedAmount)
            );
          }
          if (m.bankPayoutId === payout.id) {
            const prev = maxSeqMap.get(m.settlementBatchId) ?? 0;
            if (m.allocationSequence > prev) maxSeqMap.set(m.settlementBatchId, m.allocationSequence);
          }
        }

        const createdMatches: BankReconciliationMatch[] = [];
        for (let idx = 0; idx < normalizedAllocs.length; idx++) {
          const alloc = normalizedAllocs[idx]!;
          const batch = batchMap.get(alloc.settlementBatchId)!;
          if (batch.marketplaceAccountId !== payout.marketplaceAccountId) {
            throw new DomainConflictError(
              "Cannot allocate BankPayout to a SettlementBatch of a different MarketplaceAccount",
              "CROSS_ACCOUNT_PAYOUT_ALLOCATION"
            );
          }
          if (batch.currency !== SETTLEMENT_SUPPORTED_CURRENCY || payout.currency !== SETTLEMENT_SUPPORTED_CURRENCY) {
            throw new DomainValidationError("Only INR payout allocations are supported");
          }
          const batchPayablePaise = toPaise(batch.expectedPayableAmount);
          if (batchPayablePaise <= 0) {
            throw new DomainConflictError(
              "Negative or zero payable SettlementBatch cannot receive positive payout allocations",
              "NON_POSITIVE_BATCH_PAYABLE"
            );
          }
          const nextBatchUsed = (batchUsedMap.get(batch.id) ?? 0) + alloc.matchedPaise;
          if (nextBatchUsed > batchPayablePaise) {
            throw new DomainConflictError(
              "Allocation exceeds SettlementBatch expectedPayableAmount",
              "BATCH_ALLOCATION_EXCEEDS_PAYABLE"
            );
          }
          batchUsedMap.set(batch.id, nextBatchUsed);

          const nextSeq = (maxSeqMap.get(batch.id) ?? 0) + 1;
          maxSeqMap.set(batch.id, nextSeq);

          const match = await tx.bankReconciliationMatch.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: payout.marketplaceAccountId,
              settlementBatchId: batch.id,
              bankPayoutId: payout.id,
              allocationSequence: nextSeq,
              matchedAmount: paiseToDecimal(alloc.matchedPaise),
              status: "ACTIVE",
              idempotencyKey: `${dto.idempotencyKey}:${idx}`,
              matchedById: tenantCtx.actorId,
            },
          });
          createdMatches.push(match);
        }

        // Update touched SettlementBatch statuses
        for (const batchId of batchIds) {
          const batch = batchMap.get(batchId)!;
          const used = batchUsedMap.get(batchId) ?? 0;
          const payable = toPaise(batch.expectedPayableAmount);
          const nextStatus = used === payable ? "RECONCILED" : "PARTIALLY_RECONCILED";
          await tx.settlementBatch.update({
            where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: batchId } },
            data: {
              status: nextStatus,
              reconciledAt: nextStatus === "RECONCILED" ? new Date() : null,
            },
          });
        }

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.BANK_RECONCILIATION_MATCH_CREATED,
          resource: "BankPayout",
          resourceId: payout.id,
          idempotencyKey: `sett:alloc:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            bankPayoutId: payout.id,
            batchIds,
            totalAllocatedPaise: totalRequestedPaise,
          },
        });

        return createdMatches;
      })
    );

    return { idempotent: inTxIdempotent, matches };
  } catch (err) {
    translateServiceError(err);
  }
}

export async function reverseBankReconciliationMatch(
  ctx: TenantContext,
  input: ReverseBankReconciliationMatchInput
): Promise<BankReconciliationMatch> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reverseBankReconciliationMatchInputSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const matchRows = await tx.$queryRaw<BankReconciliationMatch[]>`
          SELECT * FROM "BankReconciliationMatch"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.matchId}
          FOR UPDATE
        `;
        const match = matchRows[0];
        if (!match) {
          throw new DomainNotFoundError(
            "BankReconciliationMatch not found in workspace",
            "BANK_MATCH_NOT_FOUND"
          );
        }
        if (match.status === "REVERSED") {
          return match;
        }

        const reversed = await tx.bankReconciliationMatch.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: match.id } },
          data: {
            status: "REVERSED",
            reversedAt: new Date(),
            reversalReason: dto.reversalReason,
          },
        });

        const remainingActive = await tx.bankReconciliationMatch.findMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            settlementBatchId: match.settlementBatchId,
            status: "ACTIVE",
          },
        });
        const remainingPaise = remainingActive.reduce(
          (acc, m) => acc + toPaise(m.matchedAmount),
          0
        );
        await tx.settlementBatch.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: match.settlementBatchId,
            },
          },
          data: {
            status: remainingPaise > 0 ? "PARTIALLY_RECONCILED" : "OPEN",
            reconciledAt: null,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.BANK_RECONCILIATION_MATCH_REVERSED,
          resource: "BankReconciliationMatch",
          resourceId: reversed.id,
          idempotencyKey: `sett:alloc:rev:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            settlementBatchId: reversed.settlementBatchId,
            bankPayoutId: reversed.bankPayoutId,
            matchedAmount: reversed.matchedAmount.toString(),
            reversalReason: dto.reversalReason,
          },
        });

        return reversed;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function listBankPayouts(
  ctx: TenantContext,
  options: { marketplaceAccountId?: string } = {}
): Promise<BankPayout[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  return prisma.bankPayout.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(options.marketplaceAccountId
        ? { marketplaceAccountId: options.marketplaceAccountId }
        : {}),
    },
    orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
  });
}

export async function getBankPayoutDetail(
  ctx: TenantContext,
  bankPayoutId: string
): Promise<BankPayout & { settlementMatches: BankReconciliationMatch[] }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const row = await prisma.bankPayout.findUnique({
    where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: bankPayoutId } },
    include: {
      settlementMatches: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!row) {
    throw new DomainNotFoundError("BankPayout not found in workspace", "BANK_PAYOUT_NOT_FOUND");
  }
  return row;
}
