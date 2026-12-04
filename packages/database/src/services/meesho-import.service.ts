import type { AccountStatus, Channel, Prisma } from "@prisma/client";
import {
  MEESHO_IMPORT_AUDIT_ACTIONS,
  ensureMeeshoManualImportProfileInputSchema,
  meeshoAccountMetadataSchema,
  type EnsureMeeshoManualImportProfileInput,
  type MeeshoColumnMapping,
  type MeeshoImportOptions,
  type MeeshoManualImportMetadata,
  type MeeshoNormalizedOrderPreview,
  type MeeshoOrderCommitOutcome,
} from "@oms/shared";
import { prisma } from "../client";
import { withSerializableRetry } from "../transactions/retry";
import {
  ContextAuthorizationError,
  type TenantContext,
} from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainServiceError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import { ingestMeeshoManualOrderWithLock } from "./order.service";

export const MEESHO_MANUAL_EXTERNAL_SELLER_ID = "MEESHO_MANUAL_FILE";

export const DEFAULT_MEESHO_COLUMN_MAPPING: MeeshoColumnMapping = {
  externalOrderId: "Sub Order No",
  externalLineKey: null,
  externalSku: "SKU",
  title: "Product Name",
  quantity: "Quantity",
  unitPrice: "Supplier Listed Price",
  lineTotal: null,
  itemDiscountAmount: null,
  itemTaxAmount: null,
  subtotalAmount: null,
  discountAmount: null,
  taxAmount: null,
  shippingAmount: null,
  totalAmount: null,
  paymentMethod: "Payment Mode",
  codCollectedAmount: null,
  orderedAt: "Order Date",
  orderStatus: "Reason for Credit Entry",
  customerName: "Customer Name",
  shippingAddress: null,
  shippingCity: null,
  shippingState: "Customer State",
  shippingPincode: null,
};

export const DEFAULT_MEESHO_IMPORT_OPTIONS: MeeshoImportOptions = {
  lineKeyStrategy: "EXTERNAL_SKU_UNIQUE",
  dateFormat: "AUTO_IST",
};

export interface MeeshoManualImportProfileRecord {
  accountId: string;
  workspaceId: string;
  channel: "MEESHO";
  displayName: string;
  externalSellerId: string;
  status: AccountStatus;
  isActive: boolean;
  syncEnabled: boolean;
  importMode: "MANUAL_FILE";
  profileVersion: number;
  mappingProfile: MeeshoColumnMapping;
  importOptions: MeeshoImportOptions;
  updatedAt: Date;
}

export interface EnsureMeeshoManualProfileResult {
  created: boolean;
  updated: boolean;
  profile: MeeshoManualImportProfileRecord;
}

export interface CommitMeeshoOrderImportInput {
  marketplaceAccountId: string;
  expectedProfileVersion: number;
  fileSha256: string;
  totalRows: number;
  preValidationErrorCount: number;
  orders: MeeshoNormalizedOrderPreview[];
}

export interface CommitMeeshoOrderImportResult {
  marketplaceAccountId: string;
  profileVersion: number;
  fileSha256: string;
  totalRows: number;
  processedOrderCount: number;
  createdCount: number;
  idempotentCount: number;
  conflictCount: number;
  errorCount: number;
  hasNewOrders: boolean;
  allEligibleOrdersReplayed: boolean;
  hasNonReplayOutcomes: boolean;
  outcomes: MeeshoOrderCommitOutcome[];
}

function parseStoredMeeshoMetadata(
  raw: Prisma.JsonValue | null | undefined
): MeeshoManualImportMetadata {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DomainConflictError(
      "Meesho account metadata is not configured for manual file import",
      "INVALID_MANUAL_IMPORT_ACCOUNT"
    );
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate.importMode !== "MANUAL_FILE") {
    throw new DomainConflictError(
      "Marketplace account is not a MANUAL_FILE Meesho profile",
      "INVALID_MANUAL_IMPORT_ACCOUNT"
    );
  }
  return meeshoAccountMetadataSchema.validateSync(candidate, {
    abortEarly: false,
    stripUnknown: false,
  }) as MeeshoManualImportMetadata;
}

function toProfileRecord(account: {
  id: string;
  workspaceId: string;
  channel: Channel;
  displayName: string;
  externalSellerId: string;
  status: AccountStatus;
  isActive: boolean;
  syncEnabled: boolean;
  metadataJson: Prisma.JsonValue | null;
  updatedAt: Date;
}): MeeshoManualImportProfileRecord {
  const meta = parseStoredMeeshoMetadata(account.metadataJson);
  return {
    accountId: account.id,
    workspaceId: account.workspaceId,
    channel: "MEESHO",
    displayName: account.displayName,
    externalSellerId: account.externalSellerId,
    status: account.status,
    isActive: account.isActive,
    syncEnabled: account.syncEnabled,
    importMode: "MANUAL_FILE",
    profileVersion: meta.profileVersion,
    mappingProfile: meta.mappingProfile,
    importOptions: meta.importOptions,
    updatedAt: account.updatedAt,
  };
}

/**
 * Locks `User (FOR SHARE)` and verifies active BUSINESS_OWNER status inside a transaction.
 */
async function lockAndVerifyOwnerInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: ReturnType<typeof requireServiceTenantContext>
): Promise<void> {
  const users = await tx.$queryRaw<
    Array<{ id: string; role: string; status: string }>
  >`
    SELECT "id", "role"::text AS "role", "status"::text AS "status"
    FROM "User"
    WHERE "id" = ${tenantCtx.actorId}
    FOR SHARE
  `;
  const actor = users[0];
  if (!actor || actor.role !== "BUSINESS_OWNER" || actor.status !== "ACTIVE") {
    throw new ContextAuthorizationError(
      "FORBIDDEN_ROLE",
      "Active BUSINESS_OWNER account is required for Meesho manual import"
    );
  }
}

/**
 * Locks `User (FOR SHARE)` -> `MarketplaceAccount (FOR UPDATE)` and verifies all
 * manual-import invariants (`workspaceId`, `MEESHO`, `DISCONNECTED`, `isActive`, `MANUAL_FILE`).
 */
async function lockAndVerifyMeeshoManualAccountInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: ReturnType<typeof requireServiceTenantContext>,
  marketplaceAccountId: string,
  expectedProfileVersion?: number
): Promise<{ id: string; workspaceId: string; channel: Channel; profileVersion: number }> {
  await lockAndVerifyOwnerInTx(tx, tenantCtx);

  const accounts = await tx.$queryRaw<
    Array<{
      id: string;
      workspaceId: string;
      channel: Channel;
      status: AccountStatus;
      isActive: boolean;
      syncEnabled: boolean;
      metadataJson: Prisma.JsonValue | null;
    }>
  >`
    SELECT "id", "workspaceId", "channel", "status", "isActive", "syncEnabled", "metadataJson"
    FROM "MarketplaceAccount"
    WHERE "id" = ${marketplaceAccountId}
      AND "workspaceId" = ${tenantCtx.workspaceId}
    FOR UPDATE
  `;

  const account = accounts[0];
  if (!account) {
    throw new DomainNotFoundError(
      "Meesho manual import profile not found in workspace",
      "MARKETPLACE_ACCOUNT_NOT_FOUND"
    );
  }
  if (account.channel !== "MEESHO") {
    throw new DomainConflictError(
      "Manual CSV import is restricted to MEESHO accounts",
      "INVALID_MANUAL_IMPORT_ACCOUNT"
    );
  }
  if (account.status !== "DISCONNECTED") {
    throw new DomainConflictError(
      "Meesho manual import account must remain DISCONNECTED from API sync",
      "INVALID_MANUAL_IMPORT_ACCOUNT"
    );
  }
  if (!account.isActive) {
    throw new DomainConflictError(
      "Meesho manual import profile is inactive",
      "MARKETPLACE_ACCOUNT_INACTIVE"
    );
  }

  const meta = parseStoredMeeshoMetadata(account.metadataJson);
  if (
    expectedProfileVersion !== undefined &&
    meta.profileVersion !== expectedProfileVersion
  ) {
    throw new DomainConflictError(
      `Meesho mapping profile version mismatch (expected ${expectedProfileVersion}, current ${meta.profileVersion})`,
      "PROFILE_VERSION_CONFLICT"
    );
  }

  return {
    id: account.id,
    workspaceId: account.workspaceId,
    channel: account.channel,
    profileVersion: meta.profileVersion,
  };
}

/**
 * Reads the workspace's Meesho manual-import profile (`null` if not yet initialized).
 */
export async function getMeeshoManualImportProfile(
  ctx: TenantContext
): Promise<MeeshoManualImportProfileRecord | null> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const account = await prisma.marketplaceAccount.findUnique({
    where: {
      workspaceId_channel_externalSellerId: {
        workspaceId: tenantCtx.workspaceId,
        channel: "MEESHO",
        externalSellerId: MEESHO_MANUAL_EXTERNAL_SELLER_ID,
      },
    },
    select: {
      id: true,
      workspaceId: true,
      channel: true,
      displayName: true,
      externalSellerId: true,
      status: true,
      isActive: true,
      syncEnabled: true,
      metadataJson: true,
      updatedAt: true,
    },
  });

  if (!account) return null;
  return toProfileRecord(account);
}

/**
 * Idempotently creates or updates the workspace's Meesho manual-import profile
 * (`status = DISCONNECTED`, `isActive = true`, `syncEnabled = false`, `importMode = MANUAL_FILE`)
 * under `User FOR SHARE -> MarketplaceAccount FOR UPDATE`.
 */
export async function ensureMeeshoManualImportProfile(
  ctx: TenantContext,
  input: EnsureMeeshoManualImportProfileInput = {}
): Promise<EnsureMeeshoManualProfileResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(
    ensureMeeshoManualImportProfileInputSchema,
    input
  );

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await lockAndVerifyOwnerInTx(tx, tenantCtx);

        const locked = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            channel: Channel;
            displayName: string;
            externalSellerId: string;
            status: AccountStatus;
            isActive: boolean;
            syncEnabled: boolean;
            metadataJson: Prisma.JsonValue | null;
            updatedAt: Date;
          }>
        >`
          SELECT "id", "workspaceId", "channel", "displayName", "externalSellerId",
                 "status", "isActive", "syncEnabled", "metadataJson", "updatedAt"
          FROM "MarketplaceAccount"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "channel" = 'MEESHO'
            AND "externalSellerId" = ${MEESHO_MANUAL_EXTERNAL_SELLER_ID}
          FOR UPDATE
        `;

        const existing = locked[0];
        if (!existing) {
          const initialMeta: MeeshoManualImportMetadata = {
            importMode: "MANUAL_FILE",
            profileVersion: 1,
            mappingProfile: dto.mappingProfile ?? DEFAULT_MEESHO_COLUMN_MAPPING,
            importOptions: dto.importOptions ?? DEFAULT_MEESHO_IMPORT_OPTIONS,
            updatedAt: new Date().toISOString(),
          };
          const validatedMeta = (await meeshoAccountMetadataSchema.validate(
            initialMeta,
            { abortEarly: false, stripUnknown: false }
          )) as MeeshoManualImportMetadata;

          const created = await tx.marketplaceAccount.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              channel: "MEESHO",
              displayName: dto.displayName ?? "Meesho Manual CSV Import",
              externalSellerId: MEESHO_MANUAL_EXTERNAL_SELLER_ID,
              status: "DISCONNECTED",
              isActive: true,
              syncEnabled: false,
              metadataJson: validatedMeta as unknown as Prisma.InputJsonValue,
            },
          });

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: MEESHO_IMPORT_AUDIT_ACTIONS.MEESHO_MANUAL_PROFILE_ENSURED,
            resource: "MarketplaceAccount",
            resourceId: created.id,
            metadata: {
              channel: "MEESHO",
              importMode: "MANUAL_FILE",
              profileVersion: 1,
            },
          });

          return {
            created: true,
            updated: false,
            profile: toProfileRecord(created),
          };
        }

        if (!existing.isActive) {
          throw new DomainConflictError(
            "Meesho manual import profile is inactive",
            "MARKETPLACE_ACCOUNT_INACTIVE"
          );
        }
        if (existing.status !== "DISCONNECTED") {
          throw new DomainConflictError(
            "Meesho manual import profile must remain DISCONNECTED",
            "INVALID_MANUAL_IMPORT_ACCOUNT"
          );
        }

        const currentMeta = parseStoredMeeshoMetadata(existing.metadataJson);
        if (
          dto.expectedProfileVersion !== undefined &&
          dto.expectedProfileVersion !== currentMeta.profileVersion
        ) {
          throw new DomainConflictError(
            `Meesho mapping profile version mismatch (expected ${dto.expectedProfileVersion}, current ${currentMeta.profileVersion})`,
            "PROFILE_VERSION_CONFLICT"
          );
        }

        const hasChanges =
          dto.displayName !== undefined ||
          dto.mappingProfile !== undefined ||
          dto.importOptions !== undefined;

        if (!hasChanges) {
          return {
            created: false,
            updated: false,
            profile: toProfileRecord(existing),
          };
        }

        const nextVersion = currentMeta.profileVersion + 1;
        const nextMeta: MeeshoManualImportMetadata = {
          importMode: "MANUAL_FILE",
          profileVersion: nextVersion,
          mappingProfile: dto.mappingProfile ?? currentMeta.mappingProfile,
          importOptions: dto.importOptions ?? currentMeta.importOptions,
          updatedAt: new Date().toISOString(),
        };
        const validatedMeta = (await meeshoAccountMetadataSchema.validate(
          nextMeta,
          { abortEarly: false, stripUnknown: false }
        )) as MeeshoManualImportMetadata;

        const updated = await tx.marketplaceAccount.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: existing.id,
            },
          },
          data: {
            ...(dto.displayName !== undefined
              ? { displayName: dto.displayName }
              : {}),
            metadataJson: validatedMeta as unknown as Prisma.InputJsonValue,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: MEESHO_IMPORT_AUDIT_ACTIONS.MEESHO_MAPPING_PROFILE_UPDATED,
          resource: "MarketplaceAccount",
          resourceId: updated.id,
          metadata: {
            channel: "MEESHO",
            importMode: "MANUAL_FILE",
            previousProfileVersion: currentMeta.profileVersion,
            profileVersion: nextVersion,
          },
        });

        return {
          created: false,
          updated: true,
          profile: toProfileRecord(updated),
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Commits validated Meesho CSV orders per-order in independent transactions
 * under `User FOR SHARE -> MarketplaceAccount FOR UPDATE`, preserving partial-commit
 * isolation, safe idempotent replay, and zero auto-reservation of inventory.
 */
export async function commitMeeshoOrderImport(
  ctx: TenantContext,
  input: CommitMeeshoOrderImportInput
): Promise<CommitMeeshoOrderImportResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const marketplaceAccountId = requireNonEmptyId(
    input.marketplaceAccountId,
    "marketplaceAccountId"
  );
  if (!/^[a-f0-9]{64}$/i.test(input.fileSha256)) {
    throw new DomainValidationError("fileSha256 must be a valid SHA-256 hex digest");
  }

  // Verify account authorization & profileVersion before processing
  await withSerializableRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockAndVerifyMeeshoManualAccountInTx(
        tx,
        tenantCtx,
        marketplaceAccountId,
        input.expectedProfileVersion
      );
    })
  );

  const outcomes: MeeshoOrderCommitOutcome[] = [];
  let createdCount = 0;
  let idempotentCount = 0;
  let conflictCount = 0;
  let orderErrorCount = 0;

  for (const orderPreview of input.orders) {
    try {
      const ingestResult = await ingestMeeshoManualOrderWithLock(
        tenantCtx,
        {
          marketplaceAccountId,
          ingestionSource: "CSV_XLSX_IMPORT",
          externalOrderId: orderPreview.externalOrderId,
          paymentMethod: orderPreview.paymentMethod,
          codCollectionStatus: orderPreview.codCollectionStatus,
          currency: "INR",
          subtotalAmount: orderPreview.subtotalAmount,
          discountAmount: orderPreview.discountAmount,
          taxAmount: orderPreview.taxAmount,
          shippingAmount: orderPreview.shippingAmount,
          totalAmount: orderPreview.totalAmount,
          codCollectedAmount: orderPreview.codCollectedAmount,
          customerName: orderPreview.customerName,
          shippingAddressJson: orderPreview.shippingAddressJson,
          orderedAt: orderPreview.orderedAt,
          rawPayloadJson: {
            importMode: "MANUAL_FILE",
            fileSha256: input.fileSha256,
            profileVersion: input.expectedProfileVersion,
            mappedMarketplaceStatus: orderPreview.mappedMarketplaceStatus,
            sourceRowNumbers: orderPreview.sourceRowNumbers,
          },
          items: orderPreview.items.map((item) => ({
            externalLineKey: item.externalLineKey,
            externalSku: item.externalSku,
            productVariantId: null,
            title: item.title,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            discountAmount: item.discountAmount,
            taxAmount: item.taxAmount,
            lineTotal: item.lineTotal,
            currency: "INR",
            rawPayloadJson: {
              mappedMarketplaceStatus: item.mappedMarketplaceStatus,
            },
          })),
        },
        (tx) =>
          lockAndVerifyMeeshoManualAccountInTx(
            tx,
            tenantCtx,
            marketplaceAccountId,
            input.expectedProfileVersion
          )
      );

      if (ingestResult.idempotent) {
        idempotentCount += 1;
        outcomes.push({
          externalOrderId: orderPreview.externalOrderId,
          status: "IDEMPOTENT_REPLAY",
          orderId: ingestResult.order.id,
          itemCount: orderPreview.items.length,
          code: "IDEMPOTENT_REPLAY",
          message: "Order already imported with identical payload.",
        });
      } else {
        createdCount += 1;
        outcomes.push({
          externalOrderId: orderPreview.externalOrderId,
          status: "CREATED",
          orderId: ingestResult.order.id,
          itemCount: orderPreview.items.length,
          code: null,
          message: "Order created.",
        });
      }
    } catch (err: unknown) {
      // Fail closed on account/auth/version violations
      if (err instanceof ContextAuthorizationError) {
        throw err;
      }
      if (
        err instanceof DomainServiceError &&
        (err.reason === "MARKETPLACE_ACCOUNT_NOT_FOUND" ||
          err.reason === "MARKETPLACE_ACCOUNT_INACTIVE" ||
          err.reason === "INVALID_MANUAL_IMPORT_ACCOUNT" ||
          err.reason === "PROFILE_VERSION_CONFLICT")
      ) {
        throw err;
      }

      if (err instanceof DomainConflictError) {
        conflictCount += 1;
        outcomes.push({
          externalOrderId: orderPreview.externalOrderId,
          status: "CONFLICT",
          orderId: null,
          itemCount: orderPreview.items.length,
          code: err.reason ?? err.code,
          message: err.message,
        });
      } else if (err instanceof DomainServiceError) {
        orderErrorCount += 1;
        outcomes.push({
          externalOrderId: orderPreview.externalOrderId,
          status:
            err.reason === "INVALID_VARIANT" || err.reason === "VARIANT_NOT_FOUND"
              ? "INVALID_VARIANT"
              : "VALIDATION_ERROR",
          orderId: null,
          itemCount: orderPreview.items.length,
          code: err.reason ?? err.code,
          message: err.message,
        });
      } else {
        orderErrorCount += 1;
        outcomes.push({
          externalOrderId: orderPreview.externalOrderId,
          status: "VALIDATION_ERROR",
          orderId: null,
          itemCount: orderPreview.items.length,
          code: "ORDER_IMPORT_FAILED",
          message: "Order could not be imported.",
        });
      }
    }
  }

  const processedOrderCount = input.orders.length;
  const totalErrorCount = orderErrorCount + input.preValidationErrorCount;
  const hasNewOrders = createdCount > 0;
  const allEligibleOrdersReplayed =
    processedOrderCount > 0 &&
    createdCount === 0 &&
    idempotentCount === processedOrderCount &&
    conflictCount === 0 &&
    totalErrorCount === 0;
  const hasNonReplayOutcomes = conflictCount > 0 || totalErrorCount > 0;

  await prisma.$transaction(async (tx) => {
    await recordServiceAuditEvent(tx, {
      context: tenantCtx,
      action: MEESHO_IMPORT_AUDIT_ACTIONS.MEESHO_IMPORT_COMMITTED,
      resource: "MarketplaceAccount",
      resourceId: marketplaceAccountId,
      metadata: {
        marketplaceAccountId,
        fileSha256: input.fileSha256,
        profileVersion: input.expectedProfileVersion,
        totalRows: input.totalRows,
        processedOrderCount,
        createdCount,
        idempotentCount,
        conflictCount,
        errorCount: totalErrorCount,
        hasNewOrders,
        allEligibleOrdersReplayed,
        hasNonReplayOutcomes,
      },
    });
  });

  return {
    marketplaceAccountId,
    profileVersion: input.expectedProfileVersion,
    fileSha256: input.fileSha256,
    totalRows: input.totalRows,
    processedOrderCount,
    createdCount,
    idempotentCount,
    conflictCount,
    errorCount: totalErrorCount,
    hasNewOrders,
    allEligibleOrdersReplayed,
    hasNonReplayOutcomes,
    outcomes,
  };
}
