import { createHash } from "node:crypto";
import {
  Prisma,
  type FinancialTransaction,
  type FinancialTransactionType,
  type MarketplaceAccount,
  type Order,
  type RefundTransaction,
  type SettlementBatch,
  type SettlementImportBatch,
  type SettlementImportProfile,
} from "@prisma/client";
import {
  PHASE_3_6_AUDIT_ACTIONS,
  SETTLEMENT_IMPORT_LIMITS,
  SETTLEMENT_STORAGE_BUCKET,
  SETTLEMENT_SUPPORTED_CURRENCY,
  archiveSettlementImportProfileInputSchema,
  canonicalizeSettlementProfileConfig,
  createSettlementImportProfileInputSchema,
  parseSettlementReportBytes,
  previewSettlementCsvImport,
  validateSettlementProfileConfig,
  type ArchiveSettlementImportProfileInput,
  type CanonicalFinancialTxType,
  type CreateSettlementImportProfileInput,
  type ExistingFinancialTxSnapshot,
  type SettlementColumnMapping,
  type SettlementPreviewResult,
  type SettlementProfileConfig,
  type SettlementRequiredFieldsConfig,
  type SettlementSignConvention,
} from "@oms/shared";
import { prisma } from "../client";
import { IdempotencyConflictError } from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainServiceError,
  DomainValidationError,
  ProviderUnavailableError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import { paiseToDecimal, toPaise } from "./refund.service";

export interface SettlementStorageAdapter {
  uploadObject(params: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<void>;
  downloadObject?(params: { bucket: string; path: string }): Promise<Uint8Array>;
  deleteObject(params: { bucket: string; path: string }): Promise<void>;
}

function getSettlementStorageConfig(): { baseUrl: string; serviceRoleKey: string } {
  const baseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!baseUrl || !serviceRoleKey) {
    throw new ProviderUnavailableError(
      "Supabase Storage configuration is unavailable for oms-settlement-imports",
      "SETTLEMENT_STORAGE_UNAVAILABLE"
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

export function createDefaultSupabaseSettlementStorage(): SettlementStorageAdapter {
  return {
    async uploadObject({ bucket, path, bytes, contentType }) {
      const { baseUrl, serviceRoleKey } = getSettlementStorageConfig();
      const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(path)}?bust=${Date.now()}`;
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
          `Supabase Storage upload failed for ${bucket} with status ${res.status}`,
          "SETTLEMENT_STORAGE_UPLOAD_FAILED"
        );
      }
    },
    async downloadObject({ bucket, path }) {
      const { baseUrl, serviceRoleKey } = getSettlementStorageConfig();
      const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(path)}?bust=${Date.now()}`;
      const res = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
          "Cache-Control": "no-cache",
        },
      });
      if (!res.ok) {
        throw new ProviderUnavailableError(
          `Supabase Storage download failed for ${bucket} with status ${res.status}`,
          "SETTLEMENT_STORAGE_DOWNLOAD_FAILED"
        );
      }
      return new Uint8Array(await res.arrayBuffer());
    },
    async deleteObject({ bucket, path }) {
      const { baseUrl, serviceRoleKey } = getSettlementStorageConfig();
      const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}`;
      const res = await fetch(url, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prefixes: [path] }),
      });
      if (!res.ok && res.status !== 404) {
        throw new ProviderUnavailableError(
          `Supabase Storage compensating delete failed with status ${res.status}`,
          "SETTLEMENT_STORAGE_CLEANUP_FAILED"
        );
      }
    },
  };
}

export function extractProfileConfig(profile: SettlementImportProfile): SettlementProfileConfig {
  return {
    fileFormat: profile.fileFormat,
    columnMapping: profile.columnMappingJson as unknown as SettlementColumnMapping,
    transactionTypeMapping:
      profile.transactionTypeMappingJson as unknown as Record<string, CanonicalFinancialTxType>,
    signConvention: profile.signConventionJson as unknown as SettlementSignConvention,
    requiredFields: profile.requiredFieldsJson as unknown as SettlementRequiredFieldsConfig,
  };
}

export interface SettlementProfileMutationResult {
  idempotent: boolean;
  profile: SettlementImportProfile;
}

export async function createSettlementImportProfile(
  ctx: TenantContext,
  input: CreateSettlementImportProfileInput
): Promise<SettlementProfileMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createSettlementImportProfileInputSchema, input);

  const config: SettlementProfileConfig = {
    fileFormat: dto.fileFormat,
    columnMapping: dto.columnMapping as SettlementColumnMapping,
    transactionTypeMapping: dto.transactionTypeMapping as Record<
      string,
      CanonicalFinancialTxType
    >,
    signConvention: dto.signConvention as SettlementSignConvention,
    requiredFields: dto.requiredFields as SettlementRequiredFieldsConfig,
  };
  try {
    validateSettlementProfileConfig(config);
  } catch (err) {
    throw new DomainValidationError(
      err instanceof Error ? err.message : "Invalid settlement profile mapping"
    );
  }
  const canonicalConfig = canonicalizeSettlementProfileConfig(config);

  try {
    const existingOutside = await prisma.settlementImportProfile.findUnique({
      where: {
        workspaceId_idempotencyKey: {
          workspaceId: tenantCtx.workspaceId,
          idempotencyKey: dto.idempotencyKey,
        },
      },
    });
    if (existingOutside) {
      const existingCanonical = canonicalizeSettlementProfileConfig(
        extractProfileConfig(existingOutside)
      );
      if (
        existingOutside.marketplaceAccountId !== dto.marketplaceAccountId ||
        existingOutside.profileName !== dto.profileName ||
        existingCanonical !== canonicalConfig
      ) {
        throw new IdempotencyConflictError(
          "AUDIT_LOG",
          "SettlementImportProfile idempotencyKey already used with a different payload"
        );
      }
      return { idempotent: true, profile: existingOutside };
    }

    let inTxIdempotent = false;
    const created = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;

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

        const existingInTx = await tx.settlementImportProfile.findUnique({
          where: {
            workspaceId_idempotencyKey: {
              workspaceId: tenantCtx.workspaceId,
              idempotencyKey: dto.idempotencyKey,
            },
          },
        });
        if (existingInTx) {
          const existingCanonical = canonicalizeSettlementProfileConfig(
            extractProfileConfig(existingInTx)
          );
          if (
            existingInTx.marketplaceAccountId !== dto.marketplaceAccountId ||
            existingInTx.profileName !== dto.profileName ||
            existingCanonical !== canonicalConfig
          ) {
            throw new IdempotencyConflictError(
              "AUDIT_LOG",
              "SettlementImportProfile idempotencyKey already used with a different payload"
            );
          }
          inTxIdempotent = true;
          return existingInTx;
        }

        const priorVersions = await tx.$queryRaw<SettlementImportProfile[]>`
          SELECT * FROM "SettlementImportProfile"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "marketplaceAccountId" = ${acct.id}
            AND "profileName" = ${dto.profileName}
          ORDER BY "version" DESC
          FOR UPDATE
        `;
        const nextVersion = (priorVersions[0]?.version ?? 0) + 1;

        if (dto.archivePrevious !== false && priorVersions.length > 0) {
          await tx.settlementImportProfile.updateMany({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: acct.id,
              profileName: dto.profileName,
              status: "ACTIVE",
            },
            data: { status: "ARCHIVED" },
          });
        }

        const profile = await tx.settlementImportProfile.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: acct.id,
            profileName: dto.profileName,
            version: nextVersion,
            fileFormat: config.fileFormat,
            columnMappingJson: config.columnMapping as unknown as Prisma.InputJsonValue,
            transactionTypeMappingJson:
              config.transactionTypeMapping as unknown as Prisma.InputJsonValue,
            signConventionJson: config.signConvention as unknown as Prisma.InputJsonValue,
            requiredFieldsJson: config.requiredFields as unknown as Prisma.InputJsonValue,
            status: "ACTIVE",
            idempotencyKey: dto.idempotencyKey,
            createdById: tenantCtx.actorId,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.SETTLEMENT_PROFILE_CREATED,
          resource: "SettlementImportProfile",
          resourceId: profile.id,
          idempotencyKey: `sett:prof:create:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            marketplaceAccountId: acct.id,
            profileName: profile.profileName,
            version: profile.version,
            fileFormat: profile.fileFormat,
          },
        });

        return profile;
      })
    );

    return { idempotent: inTxIdempotent, profile: created };
  } catch (err) {
    translateServiceError(err);
  }
}

export async function archiveSettlementImportProfile(
  ctx: TenantContext,
  input: ArchiveSettlementImportProfileInput
): Promise<SettlementProfileMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(archiveSettlementImportProfileInputSchema, input);

  try {
    const updated = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<SettlementImportProfile[]>`
          SELECT * FROM "SettlementImportProfile"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.profileId}
          FOR UPDATE
        `;
        const profile = rows[0];
        if (!profile) {
          throw new DomainNotFoundError(
            "SettlementImportProfile not found in workspace",
            "SETTLEMENT_PROFILE_NOT_FOUND"
          );
        }
        if (profile.status === "ARCHIVED") {
          return profile;
        }
        const archived = await tx.settlementImportProfile.update({
          where: {
            workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: profile.id },
          },
          data: { status: "ARCHIVED" },
        });
        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.SETTLEMENT_PROFILE_ARCHIVED,
          resource: "SettlementImportProfile",
          resourceId: archived.id,
          idempotencyKey: `sett:prof:arch:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            marketplaceAccountId: archived.marketplaceAccountId,
            profileName: archived.profileName,
            version: archived.version,
          },
        });
        return archived;
      })
    );
    return { idempotent: false, profile: updated };
  } catch (err) {
    translateServiceError(err);
  }
}

export async function listSettlementImportProfiles(
  ctx: TenantContext,
  options: { marketplaceAccountId?: string; status?: "ACTIVE" | "ARCHIVED" } = {}
): Promise<SettlementImportProfile[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  return prisma.settlementImportProfile.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(options.marketplaceAccountId
        ? { marketplaceAccountId: options.marketplaceAccountId }
        : {}),
      ...(options.status ? { status: options.status } : {}),
    },
    orderBy: [{ profileName: "asc" }, { version: "desc" }],
  });
}

export async function getSettlementImportProfileById(
  ctx: TenantContext,
  profileId: string
): Promise<SettlementImportProfile> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const row = await prisma.settlementImportProfile.findUnique({
    where: {
      workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: profileId },
    },
  });
  if (!row) {
    throw new DomainNotFoundError(
      "SettlementImportProfile not found in workspace",
      "SETTLEMENT_PROFILE_NOT_FOUND"
    );
  }
  return row;
}

export interface PreviewSettlementImportServiceResult {
  profile: SettlementImportProfile;
  profileConfigHash: string;
  fileSha256: string;
  preview: SettlementPreviewResult;
}

export async function previewSettlementImport(
  ctx: TenantContext,
  params: {
    marketplaceAccountId: string;
    importProfileId: string;
    fileBytes: Uint8Array;
  }
): Promise<PreviewSettlementImportServiceResult> {
  const tenantCtx = requireServiceTenantContext(ctx);

  const profile = await prisma.settlementImportProfile.findUnique({
    where: {
      workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: params.importProfileId },
    },
  });
  if (!profile || profile.marketplaceAccountId !== params.marketplaceAccountId) {
    throw new DomainNotFoundError(
      "SettlementImportProfile not found for MarketplaceAccount in workspace",
      "SETTLEMENT_PROFILE_NOT_FOUND"
    );
  }
  if (profile.status !== "ACTIVE") {
    throw new DomainConflictError(
      "Selected SettlementImportProfile version is ARCHIVED",
      "SETTLEMENT_PROFILE_ARCHIVED"
    );
  }

  const config = extractProfileConfig(profile);
  const profileConfigHash = createHash("sha256")
    .update(canonicalizeSettlementProfileConfig(config), "utf8")
    .digest("hex");
  const fileSha256 = createHash("sha256").update(params.fileBytes).digest("hex");

  const parsedCsv = await parseSettlementReportBytes(params.fileBytes, config.fileFormat);

  // Look up existing externalTransactionIds in this account for preview duplicate/conflict detection
  const extTxCol = config.columnMapping.externalTransactionId?.trim();
  const candidateExtTxIds = extTxCol
    ? Array.from(
        new Set(
          parsedCsv.rows
            .map((r) => (r.values[extTxCol] ?? "").trim())
            .filter((v) => v.length > 0)
        )
      )
    : [];

  const existingByExtId = new Map<string, ExistingFinancialTxSnapshot>();
  if (candidateExtTxIds.length > 0) {
    const existingRows = await prisma.financialTransaction.findMany({
      where: {
        workspaceId: tenantCtx.workspaceId,
        marketplaceAccountId: params.marketplaceAccountId,
        externalTransactionId: { in: candidateExtTxIds },
      },
      select: {
        id: true,
        externalTransactionId: true,
        transactionType: true,
        amount: true,
        externalOrderId: true,
      },
    });
    for (const er of existingRows) {
      if (!er.externalTransactionId) continue;
      existingByExtId.set(er.externalTransactionId, {
        id: er.id,
        externalTransactionId: er.externalTransactionId,
        transactionType: er.transactionType as CanonicalFinancialTxType,
        amountPaise: toPaise(er.amount),
        externalOrderId: er.externalOrderId,
      });
    }
  }

  const preview = previewSettlementCsvImport({
    parsedCsv,
    config,
    existingTransactionsByExtId: existingByExtId,
  });

  return { profile, profileConfigHash, fileSha256, preview };
}

export interface CommitSettlementImportInput {
  marketplaceAccountId: string;
  importProfileId: string;
  expectedFileSha256: string;
  fileName: string;
  fileMimeType: string;
  idempotencyKey: string;
}

export interface CommitSettlementImportResult {
  idempotent: boolean;
  importBatch: SettlementImportBatch;
  settlementBatches: SettlementBatch[];
  importedTransactionsCount: number;
  duplicateRowsCount: number;
  quarantinedConflictsCount: number;
}

function sanitizeSafeFileName(rawName: string): string {
  const base = rawName.replaceAll("\\", "/").split("/").pop() ?? "settlement.csv";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return cleaned || "settlement.csv";
}

export async function commitSettlementImport(
  ctx: TenantContext,
  input: CommitSettlementImportInput,
  fileBytes: Uint8Array,
  storageAdapter: SettlementStorageAdapter = createDefaultSupabaseSettlementStorage()
): Promise<CommitSettlementImportResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  if (!(fileBytes instanceof Uint8Array) || fileBytes.byteLength === 0) {
    throw new DomainValidationError("Settlement file bytes are required");
  }
  if (fileBytes.byteLength > SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new DomainValidationError("Settlement file exceeds the 5 MB limit");
  }

  const actualSha256 = createHash("sha256").update(fileBytes).digest("hex");
  if (actualSha256 !== input.expectedFileSha256) {
    throw new DomainConflictError(
      "Uploaded file SHA-256 digest does not match previewed file",
      "IMPORT_PREVIEW_MISMATCH"
    );
  }

  const safeFileName = sanitizeSafeFileName(input.fileName);

  try {
    // Fast outside-tx idempotent replay check (before uploading duplicate blob)
    const existingByKeyOutside = await prisma.settlementImportBatch.findUnique({
      where: {
        workspaceId_idempotencyKey: {
          workspaceId: tenantCtx.workspaceId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (existingByKeyOutside) {
      if (
        existingByKeyOutside.marketplaceAccountId !== input.marketplaceAccountId ||
        existingByKeyOutside.importProfileId !== input.importProfileId ||
        existingByKeyOutside.fileSha256 !== actualSha256
      ) {
        throw new IdempotencyConflictError(
          "AUDIT_LOG",
          "SettlementImportBatch idempotencyKey already used with a different file or profile"
        );
      }
      const batches = await prisma.settlementBatch.findMany({
        where: {
          workspaceId: tenantCtx.workspaceId,
          importBatchId: existingByKeyOutside.id,
        },
        orderBy: { id: "asc" },
      });
      return {
        idempotent: true,
        importBatch: existingByKeyOutside,
        settlementBatches: batches,
        importedTransactionsCount: existingByKeyOutside.importedRows,
        duplicateRowsCount: existingByKeyOutside.duplicateRows,
        quarantinedConflictsCount: existingByKeyOutside.quarantinedRows,
      };
    }

    // Load profile & pre-parse CSV/XLSX outside the interactive DB transaction (and before Storage upload)
    // so CPU-heavy workbook parsing never holds DB locks or repeats on serializable retries.
    const preTxProfile = await prisma.settlementImportProfile.findUnique({
      where: {
        workspaceId_id: {
          workspaceId: tenantCtx.workspaceId,
          id: input.importProfileId,
        },
      },
    });
    if (!preTxProfile || preTxProfile.marketplaceAccountId !== input.marketplaceAccountId) {
      throw new DomainNotFoundError(
        "SettlementImportProfile not found for MarketplaceAccount in workspace",
        "SETTLEMENT_PROFILE_NOT_FOUND"
      );
    }
    if (preTxProfile.status !== "ACTIVE") {
      throw new DomainConflictError(
        "SettlementImportProfile version is ARCHIVED",
        "SETTLEMENT_PROFILE_ARCHIVED"
      );
    }
    const preTxConfig = extractProfileConfig(preTxProfile);
    const preTxConfigHash = createHash("sha256")
      .update(canonicalizeSettlementProfileConfig(preTxConfig), "utf8")
      .digest("hex");
    const parsedCsv = await parseSettlementReportBytes(fileBytes, preTxConfig.fileFormat);

    const storagePath = `${tenantCtx.workspaceId}/${input.importProfileId}/${actualSha256}-${Date.now()}-${safeFileName}`;
    await storageAdapter.uploadObject({
      bucket: SETTLEMENT_STORAGE_BUCKET,
      path: storagePath,
      bytes: fileBytes,
      contentType: input.fileMimeType || "text/csv",
    });

    let storageCleanupError: string | null = null;
    try {
      let inTxIdempotent = false;
      const result = await withSerializableRetry(() =>
        prisma.$transaction(
          async (tx) => {
          inTxIdempotent = false;

          // §10 Lock Order Step 1: MarketplaceAccount
          const accts = await tx.$queryRaw<MarketplaceAccount[]>`
            SELECT * FROM "MarketplaceAccount"
            WHERE "workspaceId" = ${tenantCtx.workspaceId}
              AND "id" = ${input.marketplaceAccountId}
            FOR UPDATE
          `;
          const acct = accts[0];
          if (!acct) {
            throw new DomainNotFoundError(
              "MarketplaceAccount not found in workspace",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }

          // §10 Lock Order Step 2: SettlementImportProfile
          const profs = await tx.$queryRaw<SettlementImportProfile[]>`
            SELECT * FROM "SettlementImportProfile"
            WHERE "workspaceId" = ${tenantCtx.workspaceId}
              AND "marketplaceAccountId" = ${acct.id}
              AND "id" = ${input.importProfileId}
            FOR UPDATE
          `;
          const profile = profs[0];
          if (!profile) {
            throw new DomainNotFoundError(
              "SettlementImportProfile not found for MarketplaceAccount in workspace",
              "SETTLEMENT_PROFILE_NOT_FOUND"
            );
          }
          if (profile.status !== "ACTIVE") {
            throw new DomainConflictError(
              "SettlementImportProfile version is ARCHIVED",
              "SETTLEMENT_PROFILE_ARCHIVED"
            );
          }

          // §10 Lock Order Step 3: Check SettlementImportBatch idempotency & file replay rules
          const existingByKey = await tx.settlementImportBatch.findUnique({
            where: {
              workspaceId_idempotencyKey: {
                workspaceId: tenantCtx.workspaceId,
                idempotencyKey: input.idempotencyKey,
              },
            },
          });
          if (existingByKey) {
            if (
              existingByKey.marketplaceAccountId !== acct.id ||
              existingByKey.importProfileId !== profile.id ||
              existingByKey.fileSha256 !== actualSha256
            ) {
              throw new IdempotencyConflictError(
                "AUDIT_LOG",
                "SettlementImportBatch idempotencyKey already used with a different file or profile"
              );
            }
            inTxIdempotent = true;
            const batches = await tx.settlementBatch.findMany({
              where: {
                workspaceId: tenantCtx.workspaceId,
                importBatchId: existingByKey.id,
              },
              orderBy: { id: "asc" },
            });
            return {
              importBatch: existingByKey,
              settlementBatches: batches,
              importedTransactionsCount: existingByKey.importedRows,
              duplicateRowsCount: existingByKey.duplicateRows,
              quarantinedConflictsCount: existingByKey.quarantinedRows,
            };
          }

          const priorWithSameDigest = await tx.settlementImportBatch.findMany({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: acct.id,
              fileSha256: actualSha256,
              status: "COMMITTED",
            },
            orderBy: { createdAt: "asc" },
          });
          if (priorWithSameDigest.length > 0) {
            const sameProfile = priorWithSameDigest.find((b) => b.importProfileId === profile.id);
            if (sameProfile) {
              throw new DomainConflictError(
                "Settlement report file was already committed with this profile",
                "DUPLICATE_IMPORT_FILE"
              );
            }
            throw new DomainConflictError(
              "Settlement report file was already committed under a different profile version; changed-profile reprocessing is blocked",
              "PROFILE_REPROCESS_BLOCKED"
            );
          }

          // Revalidate authoritative locked profile configuration matches pre-parsed snapshot
          const config = extractProfileConfig(profile);
          const lockedConfigHash = createHash("sha256")
            .update(canonicalizeSettlementProfileConfig(config), "utf8")
            .digest("hex");
          if (lockedConfigHash !== preTxConfigHash) {
            throw new DomainConflictError(
              "SettlementImportProfile configuration changed concurrently; please retry.",
              "SETTLEMENT_PROFILE_MODIFIED"
            );
          }

          const extSettlementIds = Array.from(
            new Set(
              parsedCsv.rows
                .map((r) => (r.values[config.columnMapping.externalSettlementId.trim()] ?? "").trim())
                .filter((v) => v.length > 0)
            )
          ).sort();

          // §10 Lock Order Step 4: SettlementBatch (id ASC)
          const existingBatches =
            extSettlementIds.length > 0
              ? await tx.$queryRaw<SettlementBatch[]>`
                  SELECT * FROM "SettlementBatch"
                  WHERE "workspaceId" = ${tenantCtx.workspaceId}
                    AND "marketplaceAccountId" = ${acct.id}
                    AND "externalSettlementId" = ANY(${extSettlementIds}::text[])
                  ORDER BY "id" ASC
                  FOR UPDATE
                `
              : [];
          const batchByExtId = new Map(existingBatches.map((b) => [b.externalSettlementId, b]));

          // §10 Lock Order Step 5: Order (id ASC)
          const extOrderCol = config.columnMapping.externalOrderId?.trim();
          const candidateExtOrderIds = extOrderCol
            ? Array.from(
                new Set(
                  parsedCsv.rows
                    .map((r) => (r.values[extOrderCol] ?? "").trim())
                    .filter((v) => v.length > 0)
                )
              ).sort()
            : [];
          const matchedOrders =
            candidateExtOrderIds.length > 0
              ? await tx.$queryRaw<Order[]>`
                  SELECT * FROM "Order"
                  WHERE "workspaceId" = ${tenantCtx.workspaceId}
                    AND "marketplaceAccountId" = ${acct.id}
                    AND "externalOrderId" = ANY(${candidateExtOrderIds}::text[])
                  ORDER BY "id" ASC
                  FOR UPDATE
                `
              : [];
          const orderByExtId = new Map(matchedOrders.map((o) => [o.externalOrderId, o]));

          // §10 Lock Order Step 6: RefundTransaction (id ASC)
          const extRefundCol = config.columnMapping.externalRefundId?.trim();
          const candidateExtRefundIds = extRefundCol
            ? Array.from(
                new Set(
                  parsedCsv.rows
                    .map((r) => (r.values[extRefundCol] ?? "").trim())
                    .filter((v) => v.length > 0)
                )
              ).sort()
            : [];
          const matchedRefunds =
            candidateExtRefundIds.length > 0
              ? await tx.$queryRaw<RefundTransaction[]>`
                  SELECT * FROM "RefundTransaction"
                  WHERE "workspaceId" = ${tenantCtx.workspaceId}
                    AND "externalRefundId" = ANY(${candidateExtRefundIds}::text[])
                  ORDER BY "id" ASC
                  FOR UPDATE
                `
              : [];
          const refundByExtId = new Map<string, RefundTransaction>();
          for (const rf of matchedRefunds) {
            if (rf.externalRefundId) refundByExtId.set(rf.externalRefundId, rf);
          }

          // §10 Lock Order Step 7: FinancialTransaction (id ASC)
          const extTxCol = config.columnMapping.externalTransactionId?.trim();
          const candidateExtTxIds = extTxCol
            ? Array.from(
                new Set(
                  parsedCsv.rows
                    .map((r) => (r.values[extTxCol] ?? "").trim())
                    .filter((v) => v.length > 0)
                )
              ).sort()
            : [];
          const lockedExistingTxs =
            candidateExtTxIds.length > 0
              ? await tx.$queryRaw<FinancialTransaction[]>`
                  SELECT * FROM "FinancialTransaction"
                  WHERE "workspaceId" = ${tenantCtx.workspaceId}
                    AND "marketplaceAccountId" = ${acct.id}
                    AND "externalTransactionId" = ANY(${candidateExtTxIds}::text[])
                  ORDER BY "id" ASC
                  FOR UPDATE
                `
              : [];
          const existingByExtTxId = new Map<string, ExistingFinancialTxSnapshot>();
          for (const et of lockedExistingTxs) {
            if (!et.externalTransactionId) continue;
            existingByExtTxId.set(et.externalTransactionId, {
              id: et.id,
              externalTransactionId: et.externalTransactionId,
              transactionType: et.transactionType as CanonicalFinancialTxType,
              amountPaise: toPaise(et.amount),
              externalOrderId: et.externalOrderId,
            });
          }

          const preview = previewSettlementCsvImport({
            parsedCsv,
            config,
            existingTransactionsByExtId: existingByExtTxId,
          });
          if (preview.errors.length > 0) {
            throw new DomainValidationError(
              `Settlement report contains ${preview.errors.length} blocking row validation error(s)`,
              "SETTLEMENT_IMPORT_ROW_ERRORS"
            );
          }

          const importBatch = await tx.settlementImportBatch.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: acct.id,
              importProfileId: profile.id,
              importProfileVersion: profile.version,
              mappingSnapshotJson: JSON.parse(
                canonicalizeSettlementProfileConfig(config)
              ) as Prisma.InputJsonValue,
              fileName: safeFileName,
              fileMimeType: input.fileMimeType || "text/csv",
              fileSizeBytes: fileBytes.byteLength,
              fileSha256: actualSha256,
              storageBucket: SETTLEMENT_STORAGE_BUCKET,
              storagePath,
              status: "COMMITTED",
              totalRows: preview.summary.totalRows,
              importedRows: preview.summary.validNewCount,
              duplicateRows: preview.summary.exactDuplicateCount,
              quarantinedRows: preview.summary.conflictCount,
              idempotencyKey: input.idempotencyKey,
              uploadedById: tenantCtx.actorId,
              committedAt: new Date(),
            },
          });

          // Group valid rows by externalSettlementId and create/update SettlementBatches
          const touchedBatches: SettlementBatch[] = [];
          const batchDeltaByExtId = new Map<
            string,
            {
              creditsPaise: number;
              deductionsPaise: number;
              settlementDate: Date;
              periodStart: Date;
              periodEnd: Date;
            }
          >();

          for (const row of preview.validRows) {
            const existing = batchDeltaByExtId.get(row.externalSettlementId) ?? {
              creditsPaise: 0,
              deductionsPaise: 0,
              settlementDate: new Date(row.settlementDateIso),
              periodStart: new Date(row.periodStartIso),
              periodEnd: new Date(row.periodEndIso),
            };
            if (row.amountPaise > 0) existing.creditsPaise += row.amountPaise;
            else existing.deductionsPaise += row.amountPaise;
            batchDeltaByExtId.set(row.externalSettlementId, existing);
          }

          for (const [extSettId, delta] of batchDeltaByExtId.entries()) {
            const existingBatch = batchByExtId.get(extSettId);
            if (!existingBatch) {
              const createdBatch = await tx.settlementBatch.create({
                data: {
                  workspaceId: tenantCtx.workspaceId,
                  marketplaceAccountId: acct.id,
                  importBatchId: importBatch.id,
                  externalSettlementId: extSettId,
                  periodStart: delta.periodStart,
                  periodEnd: delta.periodEnd,
                  settlementDate: delta.settlementDate,
                  currency: SETTLEMENT_SUPPORTED_CURRENCY,
                  grossCreditsAmount: paiseToDecimal(delta.creditsPaise),
                  totalDeductionsAmount: paiseToDecimal(delta.deductionsPaise),
                  expectedPayableAmount: paiseToDecimal(
                    delta.creditsPaise + delta.deductionsPaise
                  ),
                  status: "OPEN",
                  idempotencyKey: `${input.idempotencyKey}:batch:${extSettId}`,
                },
              });
              batchByExtId.set(extSettId, createdBatch);
              touchedBatches.push(createdBatch);
            } else {
              const nextCredits = toPaise(existingBatch.grossCreditsAmount) + delta.creditsPaise;
              const nextDeductions =
                toPaise(existingBatch.totalDeductionsAmount) + delta.deductionsPaise;
              const updatedBatch = await tx.settlementBatch.update({
                where: {
                  workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: existingBatch.id },
                },
                data: {
                  grossCreditsAmount: paiseToDecimal(nextCredits),
                  totalDeductionsAmount: paiseToDecimal(nextDeductions),
                  expectedPayableAmount: paiseToDecimal(nextCredits + nextDeductions),
                },
              });
              batchByExtId.set(extSettId, updatedBatch);
              touchedBatches.push(updatedBatch);
            }
          }

          // Insert canonical FinancialTransaction rows
          for (const row of preview.validRows) {
            const targetBatch = batchByExtId.get(row.externalSettlementId)!;
            const matchedOrder = row.externalOrderId
              ? orderByExtId.get(row.externalOrderId)
              : undefined;
            const matchedRefund = row.externalRefundId
              ? refundByExtId.get(row.externalRefundId)
              : undefined;

            const rowHash = createHash("sha256")
              .update(
                JSON.stringify({
                  externalSettlementId: row.externalSettlementId,
                  externalTransactionId: row.externalTransactionId,
                  transactionType: row.transactionType,
                  amountPaise: row.amountPaise,
                  rawRowJson: row.rawRowJson,
                }),
                "utf8"
              )
              .digest("hex");

            await tx.financialTransaction.create({
              data: {
                workspaceId: tenantCtx.workspaceId,
                marketplaceAccountId: acct.id,
                settlementBatchId: targetBatch.id,
                importBatchId: importBatch.id,
                orderId: matchedOrder?.id ?? null,
                refundTransactionId:
                  matchedRefund &&
                  (!matchedOrder || matchedRefund.orderId === matchedOrder.id)
                    ? matchedRefund.id
                    : null,
                externalTransactionId: row.externalTransactionId,
                externalOrderId: row.externalOrderId,
                externalRefundId: row.externalRefundId,
                transactionType: row.transactionType as FinancialTransactionType,
                status: row.status,
                matchStatus: matchedOrder
                  ? "AUTO_MATCHED"
                  : row.externalOrderId
                    ? "UNMATCHED"
                    : "NOT_APPLICABLE",
                amount: paiseToDecimal(row.amountPaise),
                currency: SETTLEMENT_SUPPORTED_CURRENCY,
                occurredAt: new Date(row.occurredAtIso),
                rawRowJson: row.rawRowJson as Prisma.InputJsonValue,
                rowHash,
                idempotencyKey: `${input.idempotencyKey}:row:${row.rowNumber}`,
              },
            });
          }

          // Quarantine changed-payload duplicate conflicts (D3.6-2) without overwriting posted rows
          for (const conflict of preview.conflicts) {
            const targetBatch = batchByExtId.get(conflict.row.externalSettlementId);
            const existingIsDbRow = !conflict.existing.id.startsWith("in-file-row-");
            await tx.reconciliationDiscrepancy.create({
              data: {
                workspaceId: tenantCtx.workspaceId,
                marketplaceAccountId: acct.id,
                settlementBatchId: targetBatch?.id ?? null,
                financialTransactionId: existingIsDbRow ? conflict.existing.id : null,
                category: "DUPLICATE_CONFLICT",
                expectedAmount: paiseToDecimal(conflict.existing.amountPaise),
                actualAmount: paiseToDecimal(conflict.row.amountPaise),
                varianceAmount: paiseToDecimal(
                  conflict.row.amountPaise - conflict.existing.amountPaise
                ),
                status: "OPEN",
                resolutionNotes: conflict.reason,
                idempotencyKey: `${input.idempotencyKey}:conflict:${conflict.row.rowNumber}`,
              },
            });
          }

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: PHASE_3_6_AUDIT_ACTIONS.SETTLEMENT_IMPORT_COMMITTED,
            resource: "SettlementImportBatch",
            resourceId: importBatch.id,
            idempotencyKey: `sett:imp:${tenantCtx.workspaceId}:${input.idempotencyKey}`,
            metadata: {
              marketplaceAccountId: acct.id,
              importProfileId: profile.id,
              importProfileVersion: profile.version,
              fileSha256: actualSha256,
              totalRows: importBatch.totalRows,
              importedRows: importBatch.importedRows,
              duplicateRows: importBatch.duplicateRows,
              quarantinedRows: importBatch.quarantinedRows,
            },
          });

          return {
            importBatch,
            settlementBatches: touchedBatches,
            importedTransactionsCount: preview.summary.validNewCount,
            duplicateRowsCount: preview.summary.exactDuplicateCount,
            quarantinedConflictsCount: preview.summary.conflictCount,
          };
        },
        {
          // 5s maxWait bounds pool contention; 20s timeout gives ~3x headroom over observed 6s remote Supabase latency
          // for multi-row inserts + deferred triggers now that CSV/XLSX parsing runs outside the transaction.
          maxWait: 5_000,
          timeout: 20_000,
        }
      )
      );

      return { idempotent: inTxIdempotent, ...result };
    } catch (dbErr) {
      try {
        await storageAdapter.deleteObject({
          bucket: SETTLEMENT_STORAGE_BUCKET,
          path: storagePath,
        });
      } catch (cleanupErr) {
        storageCleanupError =
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        console.error("[settlement-import] compensating storage cleanup failed", {
          bucket: SETTLEMENT_STORAGE_BUCKET,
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
    if (err instanceof DomainServiceError) throw err;
    translateServiceError(err);
  }
}
