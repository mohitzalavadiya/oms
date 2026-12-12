import type { MarketplaceCredential } from "@prisma/client";
import { BATCH6_AUDIT_ACTIONS, PHASE_3_3_AUDIT_ACTIONS } from "@oms/shared";
import { prisma } from "../client";
import {
  createCredentialVault,
  createEnvCredentialCipherProvider,
  type LocalCredentialCipherProvider,
} from "../security/credential-vault";
import { CredentialVaultError } from "../security/aad";
import { normalizeKeyVersion } from "../security/key-ring";
import { withSerializableRetry } from "../transactions/retry";
import {
  assertPlatformAdminContext,
  assertTenantContext,
  ContextAuthorizationError,
  isPlatformAdminContext,
  resolveSystemAccountContextInternal,
  type PlatformAdminContext,
  type TenantContext,
} from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
} from "./errors";

export type RedactedCredentialRecord = Omit<MarketplaceCredential, "encryptedPayload"> & {
  readonly payloadRedacted: true;
};

export interface PersistEncryptedCredentialInput {
  readonly marketplaceAccountId: string;
  readonly payload: Record<string, unknown>;
  readonly expiresAt?: Date | string | null;
}

export interface PersistEncryptedCredentialResult {
  readonly marketplaceAccountId: string;
  readonly workspaceId: string;
  readonly deactivatedCredentialCount: number;
  readonly credential: RedactedCredentialRecord;
}

export interface CompleteEncryptedTokenRefreshInput {
  readonly marketplaceAccountId: string;
  readonly lockOwner: string;
  readonly tokenRefreshGeneration: number;
  readonly payload: Record<string, unknown>;
  readonly expiresAt?: Date | string | null;
}

export interface ReencryptCredentialInput {
  readonly credentialId: string;
}

export interface ReencryptCredentialResult {
  readonly credentialId: string;
  readonly workspaceId: string;
  readonly marketplaceAccountId: string;
  readonly version: number;
  readonly previousKeyVersion: string;
  readonly nextKeyVersion: string;
  readonly reencrypted: boolean;
  readonly alreadyActiveKeyVersion: boolean;
  readonly credential: RedactedCredentialRecord;
}

export interface EvaluateKeyRetirementInput {
  readonly retiringKeyVersion: string;
  readonly backupRetentionCleared: boolean;
  readonly operatorSignOff?: string | null;
  readonly backupRetentionEvidenceNote?: string | null;
}

export interface KeyVersionRetirementEvaluation {
  readonly retiringKeyVersion: string;
  readonly eligibleToRetire: boolean;
  readonly databaseGatePassed: boolean;
  readonly backupGatePassed: boolean;
  readonly automatedBackupInspectionSupported: false;
  readonly counts: {
    readonly activeCount: number;
    readonly inactiveCount: number;
    readonly rotatedCount: number;
    readonly revokedCount: number;
    readonly totalRemainingCount: number;
  };
  readonly blockedReasons: readonly string[];
}

export interface CredentialVaultServiceDependencies {
  readonly getCipherProvider?: () => LocalCredentialCipherProvider;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseOptionalNullableDate(value: Date | string | null | undefined, fieldName: string): Date | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new DomainValidationError(`${fieldName} must be null or a valid Date/ISO string`);
  }
  return parsed;
}

const REDACTED_CREDENTIAL_SELECT = {
  id: true,
  workspaceId: true,
  marketplaceAccountId: true,
  version: true,
  isActive: true,
  keyVersion: true,
  expiresAt: true,
  rotatedAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function createCredentialVaultServiceInternal(
  deps: CredentialVaultServiceDependencies = {}
) {
  function resolveVault() {
    const provider = deps.getCipherProvider
      ? deps.getCipherProvider()
      : createEnvCredentialCipherProvider(process.env);
    return createCredentialVault(provider);
  }

  async function persistEncryptedCredentialForAccount(
    ctx: unknown,
    input: PersistEncryptedCredentialInput
  ): Promise<PersistEncryptedCredentialResult> {
    const tenantCtx = requireServiceTenantContext(ctx);
    const marketplaceAccountId = requireNonEmptyId(input?.marketplaceAccountId, "marketplaceAccountId");
    if (!isPlainRecord(input?.payload) || Object.keys(input.payload).length === 0) {
      throw new DomainValidationError("payload must be a non-empty plain JSON object");
    }
    const expiresAt = parseOptionalNullableDate(input.expiresAt, "expiresAt");
    const vault = resolveVault();

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT u."id"
            FROM "Workspace" w
            INNER JOIN "User" u ON u."id" = w."ownerId"
            WHERE w."id" = ${tenantCtx.workspaceId}
            FOR SHARE OF u
          `;

          const lockedAccount = await tx.$queryRaw<Array<{ id: string; workspaceId: string }>>`
            SELECT "id", "workspaceId"
            FROM "MarketplaceAccount"
            WHERE "id" = ${marketplaceAccountId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
            FOR UPDATE
          `;
          if (lockedAccount.length !== 1) {
            throw new DomainNotFoundError(
              "Marketplace account not found in workspace",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }

          const resolved = await resolveSystemAccountContextInternal({ marketplaceAccountId, tx });
          if (resolved.account.workspaceId !== tenantCtx.workspaceId) {
            throw new DomainNotFoundError(
              "Marketplace account not found in workspace",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }
          if (!resolved.eligibility.isOwnerActive) {
            throw new ContextAuthorizationError(
              "ACCOUNT_SUSPENDED",
              "Workspace business owner is suspended or inactive",
              403
            );
          }
          if (
            !resolved.eligibility.isAccountActive ||
            resolved.account.status === "DISCONNECTED" ||
            resolved.account.status === "SUSPENDED"
          ) {
            throw new ContextAuthorizationError(
              "SYSTEM_ACCOUNT_INELIGIBLE",
              "Marketplace account is inactive, disconnected, or suspended",
              403
            );
          }

          const latestAgg = await tx.marketplaceCredential.aggregate({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
            },
            _max: { version: true },
          });
          const nextVersion = (latestAgg._max.version ?? 0) + 1;

          // Synchronous local AES-256-GCM encryption bound to exact persisted nextVersion
          const sealed = vault.encryptForCredential({
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId,
            credentialVersion: nextVersion,
            payload: input.payload,
          });

          const now = new Date();
          const deactivated = await tx.marketplaceCredential.updateMany({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
              isActive: true,
            },
            data: {
              isActive: false,
              rotatedAt: now,
            },
          });

          const inserted = await tx.marketplaceCredential.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
              version: nextVersion,
              isActive: true,
              encryptedPayload: sealed.encryptedPayload,
              keyVersion: sealed.keyVersion,
              expiresAt,
            },
            select: REDACTED_CREDENTIAL_SELECT,
          });

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_CREDENTIAL_ROTATED,
            resource: "MarketplaceCredential",
            resourceId: inserted.id,
            metadata: {
              marketplaceAccountId,
              version: inserted.version,
              keyVersion: inserted.keyVersion,
              deactivatedCredentialCount: deactivated.count,
            },
          });

          return {
            marketplaceAccountId,
            workspaceId: tenantCtx.workspaceId,
            deactivatedCredentialCount: deactivated.count,
            credential: {
              ...inserted,
              payloadRedacted: true as const,
            },
          };
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function completeEncryptedTokenRefreshPersistence(
    ctx: unknown,
    input: CompleteEncryptedTokenRefreshInput
  ): Promise<PersistEncryptedCredentialResult> {
    const tenantCtx = requireServiceTenantContext(ctx);
    const marketplaceAccountId = requireNonEmptyId(input?.marketplaceAccountId, "marketplaceAccountId");
    const lockOwner = requireNonEmptyId(input?.lockOwner, "lockOwner");
    const tokenRefreshGeneration = input?.tokenRefreshGeneration;
    if (
      typeof tokenRefreshGeneration !== "number" ||
      !Number.isSafeInteger(tokenRefreshGeneration) ||
      tokenRefreshGeneration < 0
    ) {
      throw new DomainValidationError("tokenRefreshGeneration must be a non-negative integer");
    }
    if (!isPlainRecord(input?.payload) || Object.keys(input.payload).length === 0) {
      throw new DomainValidationError("payload must be a non-empty plain JSON object");
    }
    const expiresAt = parseOptionalNullableDate(input.expiresAt, "expiresAt");
    const vault = resolveVault();

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
            UPDATE "MarketplaceAccount"
            SET "updatedAt" = NOW()
            WHERE "id" = ${marketplaceAccountId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
              AND "tokenRefreshLockOwner" = ${lockOwner}
              AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
              AND "tokenRefreshExpiresAt" IS NOT NULL
              AND "tokenRefreshExpiresAt" > NOW()
            RETURNING "id"
          `;

          if (lockedRows.length !== 1) {
            const existsInWorkspace = await tx.marketplaceAccount.findFirst({
              where: { id: marketplaceAccountId, workspaceId: tenantCtx.workspaceId },
              select: { id: true },
            });
            if (!existsInWorkspace) {
              throw new DomainNotFoundError(
                "Marketplace account not found in workspace",
                "MARKETPLACE_ACCOUNT_NOT_FOUND"
              );
            }
            throw new DomainConflictError(
              "OAuth token refresh lock ownership or generation was lost; credential update aborted",
              "OAUTH_REFRESH_LOCK_LOST"
            );
          }

          const resolved = await resolveSystemAccountContextInternal({ marketplaceAccountId, tx });
          if (resolved.account.workspaceId !== tenantCtx.workspaceId) {
            throw new DomainNotFoundError(
              "Marketplace account not found in workspace",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }
          if (!resolved.eligibility.isOwnerActive) {
            throw new ContextAuthorizationError(
              "ACCOUNT_SUSPENDED",
              "Workspace business owner is suspended or inactive; token refresh is blocked",
              403
            );
          }
          if (
            !resolved.eligibility.isAccountActive ||
            resolved.account.status === "DISCONNECTED" ||
            resolved.account.status === "SUSPENDED"
          ) {
            throw new ContextAuthorizationError(
              "SYSTEM_ACCOUNT_INELIGIBLE",
              "Marketplace account is inactive, disconnected, or suspended for token refresh",
              403
            );
          }

          const latestAgg = await tx.marketplaceCredential.aggregate({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
            },
            _max: { version: true },
          });
          const nextVersion = (latestAgg._max.version ?? 0) + 1;

          // Synchronous local AES-256-GCM encryption bound to exact persisted nextVersion
          const sealed = vault.encryptForCredential({
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId,
            credentialVersion: nextVersion,
            payload: input.payload,
          });

          const now = new Date();
          const deactivated = await tx.marketplaceCredential.updateMany({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
              isActive: true,
            },
            data: {
              isActive: false,
              rotatedAt: now,
            },
          });

          const inserted = await tx.marketplaceCredential.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
              version: nextVersion,
              isActive: true,
              encryptedPayload: sealed.encryptedPayload,
              keyVersion: sealed.keyVersion,
              expiresAt,
            },
            select: REDACTED_CREDENTIAL_SELECT,
          });

          // Note: clears refresh lock and lastError cleanly without touching lastSyncedAt.
          await tx.$executeRaw`
            UPDATE "MarketplaceAccount"
            SET "tokenRefreshLockOwner" = NULL,
                "tokenRefreshExpiresAt" = NULL,
                "lastError" = NULL,
                "updatedAt" = NOW()
            WHERE "id" = ${marketplaceAccountId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
              AND "tokenRefreshLockOwner" = ${lockOwner}
              AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
          `;

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: BATCH6_AUDIT_ACTIONS.OAUTH_CREDENTIAL_ROTATED,
            resource: "MarketplaceCredential",
            resourceId: inserted.id,
            metadata: {
              marketplaceAccountId,
              version: inserted.version,
              keyVersion: inserted.keyVersion,
              deactivatedCredentialCount: deactivated.count,
              tokenRefreshGeneration,
            },
          });

          return {
            marketplaceAccountId,
            workspaceId: tenantCtx.workspaceId,
            deactivatedCredentialCount: deactivated.count,
            credential: {
              ...inserted,
              payloadRedacted: true as const,
            },
          };
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function reencryptCredentialWithActiveKey(
    ctx: unknown,
    input: ReencryptCredentialInput
  ): Promise<ReencryptCredentialResult> {
    let adminCtx: PlatformAdminContext | null = null;
    let tenantCtx: TenantContext | null = null;
    if (isPlatformAdminContext(ctx)) {
      adminCtx = assertPlatformAdminContext(ctx);
    } else {
      tenantCtx = requireServiceTenantContext(ctx);
    }

    const credentialId = requireNonEmptyId(input?.credentialId, "credentialId");
    const auditContext: PlatformAdminContext | TenantContext =
      adminCtx ?? assertTenantContext(tenantCtx);
    const vault = resolveVault();

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const preflight = await tx.marketplaceCredential.findFirst({
            where: {
              id: credentialId,
              ...(tenantCtx ? { workspaceId: tenantCtx.workspaceId } : {}),
            },
            select: {
              id: true,
              workspaceId: true,
              marketplaceAccountId: true,
            },
          });
          if (!preflight) {
            throw new DomainNotFoundError(
              "Marketplace credential not found",
              "MARKETPLACE_CREDENTIAL_NOT_FOUND"
            );
          }

          const lockedAccounts = await tx.$queryRaw<
            Array<{
              id: string;
              tokenRefreshLockOwner: string | null;
              tokenRefreshExpiresAt: Date | null;
            }>
          >`
            SELECT "id", "tokenRefreshLockOwner", "tokenRefreshExpiresAt"
            FROM "MarketplaceAccount"
            WHERE "id" = ${preflight.marketplaceAccountId}
              AND "workspaceId" = ${preflight.workspaceId}
            FOR UPDATE
          `;
          if (lockedAccounts.length !== 1) {
            throw new DomainNotFoundError(
              "Marketplace account not found",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }
          const acct = lockedAccounts[0]!;
          if (
            acct.tokenRefreshLockOwner !== null &&
            acct.tokenRefreshExpiresAt !== null &&
            acct.tokenRefreshExpiresAt.getTime() > Date.now()
          ) {
            throw new DomainConflictError(
              "Cannot re-encrypt credential while an active OAuth refresh lock is held",
              "OAUTH_REFRESH_LOCK_HELD"
            );
          }

          const lockedCreds = await tx.$queryRaw<MarketplaceCredential[]>`
            SELECT *
            FROM "MarketplaceCredential"
            WHERE "id" = ${credentialId}
              AND "workspaceId" = ${preflight.workspaceId}
            FOR UPDATE
          `;
          if (lockedCreds.length !== 1) {
            throw new DomainNotFoundError(
              "Marketplace credential not found",
              "MARKETPLACE_CREDENTIAL_NOT_FOUND"
            );
          }

          const current = lockedCreds[0]!;
          if (current.keyVersion === vault.activeKeyVersion) {
            const { encryptedPayload: _omitted, ...redacted } = current;
            void _omitted;
            return {
              credentialId: current.id,
              workspaceId: current.workspaceId,
              marketplaceAccountId: current.marketplaceAccountId,
              version: current.version,
              previousKeyVersion: current.keyVersion,
              nextKeyVersion: current.keyVersion,
              reencrypted: false,
              alreadyActiveKeyVersion: true,
              credential: {
                ...redacted,
                payloadRedacted: true as const,
              },
            };
          }

          const plaintextObj = vault.decryptCredentialRow({
            workspaceId: current.workspaceId,
            marketplaceAccountId: current.marketplaceAccountId,
            version: current.version,
            keyVersion: current.keyVersion,
            encryptedPayload: current.encryptedPayload,
          });

          const resealed = vault.encryptForCredential({
            workspaceId: current.workspaceId,
            marketplaceAccountId: current.marketplaceAccountId,
            credentialVersion: current.version,
            payload: plaintextObj,
          });

          const updated = await tx.marketplaceCredential.update({
            where: {
              workspaceId_id: {
                workspaceId: current.workspaceId,
                id: current.id,
              },
            },
            data: {
              encryptedPayload: resealed.encryptedPayload,
              keyVersion: resealed.keyVersion,
            },
            select: REDACTED_CREDENTIAL_SELECT,
          });

          await recordServiceAuditEvent(tx, {
            context: auditContext,
            action: PHASE_3_3_AUDIT_ACTIONS.CREDENTIAL_ENCRYPTION_KEY_ROTATED,
            resource: "MarketplaceCredential",
            resourceId: updated.id,
            metadata: {
              targetWorkspaceId: updated.workspaceId,
              marketplaceAccountId: updated.marketplaceAccountId,
              version: updated.version,
              previousKeyVersion: current.keyVersion,
              nextKeyVersion: updated.keyVersion,
            },
          });

          return {
            credentialId: updated.id,
            workspaceId: updated.workspaceId,
            marketplaceAccountId: updated.marketplaceAccountId,
            version: updated.version,
            previousKeyVersion: current.keyVersion,
            nextKeyVersion: updated.keyVersion,
            reencrypted: true,
            alreadyActiveKeyVersion: false,
            credential: {
              ...updated,
              payloadRedacted: true as const,
            },
          };
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function evaluateKeyVersionRetirementReadiness(
    ctx: unknown,
    input: EvaluateKeyRetirementInput
  ): Promise<KeyVersionRetirementEvaluation> {
    assertPlatformAdminContext(ctx);
    const retiringKeyVersion = normalizeKeyVersion(
      input?.retiringKeyVersion,
      "retiringKeyVersion"
    );

    const blockedReasons: string[] = [];

    let activeKeyVersion: string | null = null;
    try {
      activeKeyVersion = resolveVault().activeKeyVersion;
    } catch (err) {
      if (err instanceof CredentialVaultError) {
        blockedReasons.push(err.message);
      } else {
        throw err;
      }
    }

    if (activeKeyVersion !== null && retiringKeyVersion === activeKeyVersion) {
      blockedReasons.push(
        `Key version "${retiringKeyVersion}" is currently the active encryption key version`
      );
    }

    const [activeCount, inactiveCount, rotatedCount, revokedCount, totalRemainingCount] =
      await Promise.all([
        prisma.marketplaceCredential.count({
          where: { keyVersion: retiringKeyVersion, isActive: true },
        }),
        prisma.marketplaceCredential.count({
          where: {
            keyVersion: retiringKeyVersion,
            isActive: false,
            rotatedAt: null,
            revokedAt: null,
          },
        }),
        prisma.marketplaceCredential.count({
          where: {
            keyVersion: retiringKeyVersion,
            isActive: false,
            rotatedAt: { not: null },
            revokedAt: null,
          },
        }),
        prisma.marketplaceCredential.count({
          where: {
            keyVersion: retiringKeyVersion,
            revokedAt: { not: null },
          },
        }),
        prisma.marketplaceCredential.count({
          where: { keyVersion: retiringKeyVersion },
        }),
      ]);

    const databaseGatePassed = totalRemainingCount === 0;
    if (!databaseGatePassed) {
      blockedReasons.push(
        `Database still contains ${totalRemainingCount} credential row(s) referencing keyVersion "${retiringKeyVersion}" (active=${activeCount}, inactive=${inactiveCount}, rotated=${rotatedCount}, revoked=${revokedCount})`
      );
    }

    const hasSignOff =
      typeof input?.operatorSignOff === "string" && input.operatorSignOff.trim().length > 0;
    const backupGatePassed = input?.backupRetentionCleared === true && hasSignOff;
    if (!backupGatePassed) {
      blockedReasons.push(
        "External backup/PITR retention gate is not cleared (requires backupRetentionCleared=true and non-empty operatorSignOff)"
      );
    }

    return {
      retiringKeyVersion,
      eligibleToRetire:
        databaseGatePassed &&
        backupGatePassed &&
        activeKeyVersion !== null &&
        retiringKeyVersion !== activeKeyVersion,
      databaseGatePassed,
      backupGatePassed,
      automatedBackupInspectionSupported: false,
      counts: {
        activeCount,
        inactiveCount,
        rotatedCount,
        revokedCount,
        totalRemainingCount,
      },
      blockedReasons,
    };
  }

  return {
    persistEncryptedCredentialForAccount,
    completeEncryptedTokenRefreshPersistence,
    reencryptCredentialWithActiveKey,
    evaluateKeyVersionRetirementReadiness,
  };
}

const defaultCredentialVaultService = createCredentialVaultServiceInternal();

export async function persistEncryptedCredentialForAccount(
  ctx: unknown,
  input: PersistEncryptedCredentialInput
): Promise<PersistEncryptedCredentialResult> {
  return defaultCredentialVaultService.persistEncryptedCredentialForAccount(ctx, input);
}

export async function completeEncryptedTokenRefreshPersistence(
  ctx: unknown,
  input: CompleteEncryptedTokenRefreshInput
): Promise<PersistEncryptedCredentialResult> {
  return defaultCredentialVaultService.completeEncryptedTokenRefreshPersistence(ctx, input);
}

export async function reencryptCredentialWithActiveKey(
  ctx: unknown,
  input: ReencryptCredentialInput
): Promise<ReencryptCredentialResult> {
  return defaultCredentialVaultService.reencryptCredentialWithActiveKey(ctx, input);
}

export async function evaluateKeyVersionRetirementReadiness(
  ctx: unknown,
  input: EvaluateKeyRetirementInput
): Promise<KeyVersionRetirementEvaluation> {
  return defaultCredentialVaultService.evaluateKeyVersionRetirementReadiness(ctx, input);
}
