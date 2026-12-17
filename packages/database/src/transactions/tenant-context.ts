import { createHmac, timingSafeEqual } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { isPasswordExpired } from "@oms/shared";
import type { AccountStatus, Channel, Prisma, User, UserStatus, Workspace } from "@prisma/client";
import { prisma } from "../client";

declare const TENANT_CONTEXT_BRAND: unique symbol;
declare const PLATFORM_ADMIN_CONTEXT_BRAND: unique symbol;

/**
 * Unexported module-private capability registries.
 * Both Next.js (`./src` in dev / `./dist` in prod builds) and Node.js runtime (`./dist`)
 * resolve cleanly via package conditional `"exports"` without mixing module graphs.
 */
const VERIFIED_TENANT_CONTEXTS = new WeakSet<object>();
const VERIFIED_PLATFORM_ADMIN_CONTEXTS = new WeakSet<object>();

const INACTIVITY_COOKIE_NAME = "oms_last_active";
const INACTIVITY_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_THROTTLE_MS = 15 * 60 * 1000;
const MIN_INACTIVITY_SECRET_LENGTH = 32;

/**
 * Approved tenant context provenance sources per ADR-007.
 * Note: `SYSTEM_VERIFIED_ACCOUNT` minting is intentionally unavailable at runtime in
 * Batch 1 because `MarketplaceAccount` and `MarketplaceSyncJob` do not exist until
 * Batch 2; future internal sync/webhook services (Batch 6) will use a private
 * real-Prisma internal helper without exposing any public context factory.
 */
export type TenantContextSource = "SESSION" | "SYSTEM_VERIFIED_ACCOUNT";

export interface TenantContext {
  readonly kind: "TENANT";
  readonly workspaceId: string;
  readonly actorId: string | null;
  readonly source: TenantContextSource;
  readonly [TENANT_CONTEXT_BRAND]?: "TENANT";
}

export interface PlatformAdminContext {
  readonly kind: "PLATFORM_ADMIN";
  readonly actorId: string;
  readonly [PLATFORM_ADMIN_CONTEXT_BRAND]?: "PLATFORM_ADMIN";
}

export type ContextAuthorizationErrorCode =
  | "UNAUTHENTICATED_USER"
  | "ACCOUNT_SUSPENDED"
  | "FORBIDDEN_ROLE"
  | "WORKSPACE_NOT_PROVISIONED"
  | "WORKSPACE_OWNERSHIP_MISMATCH"
  | "PLATFORM_ADMIN_WORKSPACE_FORBIDDEN"
  | "INVALID_CONTEXT_PROVENANCE"
  | "CONTEXT_KIND_MISMATCH"
  | "CROSS_TENANT_ACCESS_DENIED"
  | "MISSING_TENANT_SCOPE"
  | "MFA_REQUIRED"
  | "PASSWORD_EXPIRED"
  | "SYSTEM_ACCOUNT_NOT_FOUND"
  | "SYSTEM_ACCOUNT_INELIGIBLE"
  | "WORKER_RUNTIME_REQUIRED"
  | "WORKER_ID_MISMATCH";

export class ContextAuthorizationError extends Error {
  readonly code: ContextAuthorizationErrorCode;
  readonly statusCode: number;

  constructor(code: ContextAuthorizationErrorCode, message: string, statusCode = 403) {
    super(message);
    this.name = "ContextAuthorizationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type UserWithWorkspace = User & { workspace: Workspace | null };

export interface ResolvedSessionTenantResult {
  user: UserWithWorkspace;
  workspace: Workspace;
  tenantContext: TenantContext;
  supabaseUserId: string;
  email: string;
  inactivityNeedsRefresh: boolean;
}

export interface ResolvedPlatformAdminResult {
  user: UserWithWorkspace;
  workspace: null;
  platformAdminContext: PlatformAdminContext;
  supabaseUserId: string;
  email: string;
  inactivityNeedsRefresh: boolean;
}

export interface RequestCookieEntry {
  readonly name: string;
  readonly value: string;
}

export interface AuthenticatedSessionCookiesInput {
  readonly cookies: ReadonlyArray<RequestCookieEntry>;
}

function assertNonEmptyIdentifier(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      `Invalid or missing ${fieldName} for security context`,
      403
    );
  }
  return value.trim();
}

function mintTenantContext(params: {
  workspaceId: string;
  actorId: string | null;
  source: TenantContextSource;
}): TenantContext {
  const workspaceId = assertNonEmptyIdentifier(params.workspaceId, "workspaceId");
  let normalizedActorId: string | null = null;
  if (params.source === "SESSION") {
    normalizedActorId = assertNonEmptyIdentifier(params.actorId, "actorId");
  } else if (params.actorId !== null) {
    normalizedActorId = assertNonEmptyIdentifier(params.actorId, "actorId");
  }

  const context: TenantContext = Object.freeze({
    kind: "TENANT" as const,
    workspaceId,
    actorId: normalizedActorId,
    source: params.source,
  });
  VERIFIED_TENANT_CONTEXTS.add(context);
  return context;
}

function mintPlatformAdminContext(params: { actorId: string }): PlatformAdminContext {
  const actorId = assertNonEmptyIdentifier(params.actorId, "actorId");
  const context: PlatformAdminContext = Object.freeze({
    kind: "PLATFORM_ADMIN" as const,
    actorId,
  });
  VERIFIED_PLATFORM_ADMIN_CONTEXTS.add(context);
  return context;
}

function validateAuthorizedBusinessOwnerUser(
  user: UserWithWorkspace | null,
  sessionMeta: { supabaseUserId: string; email: string; inactivityNeedsRefresh: boolean }
): ResolvedSessionTenantResult {
  if (!user) {
    throw new ContextAuthorizationError(
      "UNAUTHENTICATED_USER",
      "Authenticated OMS user record not found",
      401
    );
  }

  if (user.status !== "ACTIVE") {
    throw new ContextAuthorizationError(
      "ACCOUNT_SUSPENDED",
      "Account is suspended and cannot access tenant workspaces",
      403
    );
  }

  if (user.role !== "BUSINESS_OWNER") {
    throw new ContextAuthorizationError(
      "FORBIDDEN_ROLE",
      "Only active BUSINESS_OWNER accounts may resolve a workspace TenantContext",
      403
    );
  }

  if (!user.workspace) {
    throw new ContextAuthorizationError(
      "WORKSPACE_NOT_PROVISIONED",
      "Business Owner account does not have a provisioned workspace",
      403
    );
  }

  if (user.workspace.ownerId !== user.id) {
    throw new ContextAuthorizationError(
      "WORKSPACE_OWNERSHIP_MISMATCH",
      "SECURITY_VIOLATION: Workspace ownership mismatch",
      403
    );
  }

  const tenantContext = mintTenantContext({
    workspaceId: user.workspace.id,
    actorId: user.id,
    source: "SESSION",
  });

  return {
    user,
    workspace: user.workspace,
    tenantContext,
    supabaseUserId: sessionMeta.supabaseUserId,
    email: sessionMeta.email,
    inactivityNeedsRefresh: sessionMeta.inactivityNeedsRefresh,
  };
}

function validateAuthorizedPlatformAdminUser(
  user: UserWithWorkspace | null,
  sessionMeta: { supabaseUserId: string; email: string; inactivityNeedsRefresh: boolean }
): ResolvedPlatformAdminResult {
  if (!user) {
    throw new ContextAuthorizationError(
      "UNAUTHENTICATED_USER",
      "Authenticated OMS user record not found",
      401
    );
  }

  if (user.status !== "ACTIVE") {
    throw new ContextAuthorizationError(
      "ACCOUNT_SUSPENDED",
      "Account is suspended and cannot access platform administration",
      403
    );
  }

  if (user.role !== "PLATFORM_ADMIN") {
    throw new ContextAuthorizationError(
      "FORBIDDEN_ROLE",
      "Only active PLATFORM_ADMIN accounts may resolve a PlatformAdminContext",
      403
    );
  }

  if (user.workspace !== null) {
    throw new ContextAuthorizationError(
      "PLATFORM_ADMIN_WORKSPACE_FORBIDDEN",
      "SECURITY_VIOLATION: Platform Admin accounts cannot own workspaces",
      403
    );
  }

  const platformAdminContext = mintPlatformAdminContext({
    actorId: user.id,
  });

  return {
    user,
    workspace: null,
    platformAdminContext,
    supabaseUserId: sessionMeta.supabaseUserId,
    email: sessionMeta.email,
    inactivityNeedsRefresh: sessionMeta.inactivityNeedsRefresh,
  };
}

function sanitizeCookiesOnlyInput(input: unknown): RequestCookieEntry[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Request authentication input must be an object containing cookies only",
      403
    );
  }

  const record = input as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== "cookies" || !Array.isArray(record.cookies)) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Injected database clients, auth identifiers, or extra fields are not permitted",
      403
    );
  }

  return record.cookies.map((entry) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as RequestCookieEntry).name !== "string" ||
      typeof (entry as RequestCookieEntry).value !== "string"
    ) {
      throw new ContextAuthorizationError(
        "INVALID_CONTEXT_PROVENANCE",
        "SECURITY_VIOLATION: Invalid cookie entry supplied for session verification",
        403
      );
    }
    return {
      name: (entry as RequestCookieEntry).name,
      value: (entry as RequestCookieEntry).value,
    };
  });
}

function verifyServerInactivityCookie(
  cookieValue: string | undefined,
  expectedAuthUserId: string,
  fallbackLastSignInIso: string | undefined
): { valid: boolean; needsRefresh: boolean } {
  const rawSecret = process.env.SESSION_INACTIVITY_SECRET;
  if (typeof rawSecret !== "string" || rawSecret.trim().length < MIN_INACTIVITY_SECRET_LENGTH) {
    return { valid: false, needsRefresh: false };
  }
  const secret = rawSecret.trim();
  const now = Date.now();

  if (!cookieValue) {
    if (!fallbackLastSignInIso) {
      return { valid: false, needsRefresh: false };
    }
    const fallbackMs = new Date(fallbackLastSignInIso).getTime();
    if (!Number.isFinite(fallbackMs)) {
      return { valid: false, needsRefresh: false };
    }
    const fallbackElapsed = now - fallbackMs;
    if (fallbackElapsed > INACTIVITY_TIMEOUT_MS) {
      return { valid: false, needsRefresh: false };
    }
    return {
      valid: true,
      needsRefresh: fallbackElapsed > REFRESH_THROTTLE_MS,
    };
  }

  const parts = cookieValue.split(".");
  if (parts.length !== 3) {
    return { valid: false, needsRefresh: false };
  }

  const [timestampStr, cookieUserId, providedSignature] = parts;
  const timestampMs = Number.parseInt(timestampStr, 10);
  if (!Number.isFinite(timestampMs) || cookieUserId !== expectedAuthUserId) {
    return { valid: false, needsRefresh: false };
  }

  const expectedSignature = createHmac("sha256", secret)
    .update(`${timestampStr}:${cookieUserId}`)
    .digest("hex");

  const providedBuf = Buffer.from(providedSignature, "utf8");
  const expectedBuf = Buffer.from(expectedSignature, "utf8");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, needsRefresh: false };
  }

  const elapsed = now - timestampMs;
  if (elapsed > INACTIVITY_TIMEOUT_MS) {
    return { valid: false, needsRefresh: false };
  }

  return {
    valid: true,
    needsRefresh: elapsed > REFRESH_THROTTLE_MS,
  };
}

async function authenticateLiveSupabaseUser(
  rawCookies: RequestCookieEntry[],
  options?: { allowUnverifiedMfa?: boolean }
): Promise<{ authUserId: string; email: string; inactivityNeedsRefresh: boolean }> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "")
    .replace(/^['"]+|['"]+$/g, "")
    .trim();
  const supabaseAnonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "")
    .replace(/^['"]+|['"]+$/g, "")
    .trim();

  if (
    supabaseUrl.length === 0 ||
    supabaseAnonKey.length === 0 ||
    supabaseUrl === "https://placeholder.supabase.co" ||
    supabaseAnonKey === "placeholder-anon-key"
  ) {
    throw new ContextAuthorizationError(
      "UNAUTHENTICATED_USER",
      "Supabase authentication configuration is missing or placeholder",
      401
    );
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return rawCookies;
      },
      setAll() {
        // Read-only context verification boundary never mutates response cookies
      },
    },
  });

  const {
    data: { user: authUser },
    error,
  } = await supabase.auth.getUser();

  if (error || !authUser || !authUser.email || authUser.email_confirmed_at === null) {
    throw new ContextAuthorizationError(
      "UNAUTHENTICATED_USER",
      "Invalid or unauthenticated Supabase session",
      401
    );
  }

  const inactivityCookie = rawCookies.find((c) => c.name === INACTIVITY_COOKIE_NAME)?.value;
  const inactivityCheck = verifyServerInactivityCookie(
    inactivityCookie,
    authUser.id,
    authUser.last_sign_in_at
  );
  if (!inactivityCheck.valid) {
    throw new ContextAuthorizationError(
      "UNAUTHENTICATED_USER",
      "Session inactivity window invalid or expired",
      401
    );
  }

  if (!options?.allowUnverifiedMfa && process.env.OMS_ENFORCE_MFA !== "false") {
    let aalLevel: string | null | undefined = null;
    try {
      const { data: aalData, error: aalError } =
        await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (!aalError) {
        aalLevel = aalData?.currentLevel;
      }
    } catch {
      aalLevel = null;
    }
    if (aalLevel !== "aal2") {
      throw new ContextAuthorizationError(
        "MFA_REQUIRED",
        "Multi-factor authentication (AAL2) is required",
        403
      );
    }
  }

  return {
    authUserId: authUser.id,
    email: authUser.email,
    inactivityNeedsRefresh: inactivityCheck.needsRefresh,
  };
}

export interface SessionAuthOptions {
  allowUnverifiedMfa?: boolean;
  allowExpiredPassword?: boolean;
}

/**
 * Trusted server-auth boundary exported ONLY on `@oms/database/server-auth` (never on `@oms/database`).
 * Verifies the live Supabase session cookies, enforces inactivity HMAC policy,
 * enforces AAL2 MFA & 365-day password expiry (unless explicitly opted out for /settings/account),
 * queries the real `prisma` singleton, validates BUSINESS_OWNER + ownership, and mints `TenantContext`.
 */
export async function authenticateSessionTenantContext(
  input: AuthenticatedSessionCookiesInput,
  options?: SessionAuthOptions
): Promise<ResolvedSessionTenantResult> {
  const rawCookies = sanitizeCookiesOnlyInput(input);
  const { authUserId, email, inactivityNeedsRefresh } =
    await authenticateLiveSupabaseUser(rawCookies, {
      allowUnverifiedMfa: options?.allowUnverifiedMfa,
    });

  const user = await prisma.user.findUnique({
    where: { authUserId },
    include: { workspace: true },
  });

  const resolved = validateAuthorizedBusinessOwnerUser(user, {
    supabaseUserId: authUserId,
    email,
    inactivityNeedsRefresh,
  });

  if (!options?.allowExpiredPassword && isPasswordExpired(resolved.user.passwordChangedAt)) {
    throw new ContextAuthorizationError(
      "PASSWORD_EXPIRED",
      "Password has expired and must be rotated",
      403
    );
  }

  return resolved;
}

/**
 * Trusted server-auth boundary exported ONLY on `@oms/database/server-auth` (never on `@oms/database`).
 * Verifies the live Supabase session cookies, enforces inactivity HMAC policy,
 * enforces AAL2 MFA & 365-day password expiry (unless explicitly opted out for /settings/account),
 * queries the real `prisma` singleton, validates active PLATFORM_ADMIN + no workspace, and mints `PlatformAdminContext`.
 */
export async function authenticateSessionPlatformAdminContext(
  input: AuthenticatedSessionCookiesInput,
  options?: SessionAuthOptions
): Promise<ResolvedPlatformAdminResult> {
  const rawCookies = sanitizeCookiesOnlyInput(input);
  const { authUserId, email, inactivityNeedsRefresh } =
    await authenticateLiveSupabaseUser(rawCookies, {
      allowUnverifiedMfa: options?.allowUnverifiedMfa,
    });

  const user = await prisma.user.findUnique({
    where: { authUserId },
    include: { workspace: true },
  });

  const resolved = validateAuthorizedPlatformAdminUser(user, {
    supabaseUserId: authUserId,
    email,
    inactivityNeedsRefresh,
  });

  if (!options?.allowExpiredPassword && isPasswordExpired(resolved.user.passwordChangedAt)) {
    throw new ContextAuthorizationError(
      "PASSWORD_EXPIRED",
      "Password has expired and must be rotated",
      403
    );
  }

  return resolved;
}

export function isTenantContext(value: unknown): value is TenantContext {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return VERIFIED_TENANT_CONTEXTS.has(value) && Object.isFrozen(value);
}

export function isPlatformAdminContext(value: unknown): value is PlatformAdminContext {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return VERIFIED_PLATFORM_ADMIN_CONTEXTS.has(value) && Object.isFrozen(value);
}

/**
 * Verifies runtime capability provenance and structural invariants of `TenantContext`.
 * Rejects plain objects, forged `Object.freeze()` lookalikes, PlatformAdminContext,
 * and cross-workspace access when `expectedWorkspaceId` is supplied.
 */
export function assertTenantContext(
  value: unknown,
  expectedWorkspaceId?: string
): TenantContext {
  if (typeof value !== "object" || value === null) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: TenantContext is required and cannot be null or primitive",
      403
    );
  }

  if (VERIFIED_PLATFORM_ADMIN_CONTEXTS.has(value)) {
    throw new ContextAuthorizationError(
      "CONTEXT_KIND_MISMATCH",
      "SECURITY_VIOLATION: PlatformAdminContext cannot be used for tenant-scoped operations",
      403
    );
  }

  if (!VERIFIED_TENANT_CONTEXTS.has(value) || !Object.isFrozen(value)) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: TenantContext failed runtime provenance capability verification",
      403
    );
  }

  const candidate = value as TenantContext;
  if (candidate.kind !== "TENANT") {
    throw new ContextAuthorizationError(
      "CONTEXT_KIND_MISMATCH",
      "SECURITY_VIOLATION: Invalid TenantContext kind",
      403
    );
  }

  if (typeof candidate.workspaceId !== "string" || candidate.workspaceId.trim().length === 0) {
    throw new ContextAuthorizationError(
      "MISSING_TENANT_SCOPE",
      "SECURITY_VIOLATION: TenantContext missing non-empty workspaceId",
      403
    );
  }

  if (candidate.source !== "SESSION" && candidate.source !== "SYSTEM_VERIFIED_ACCOUNT") {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Unsupported TenantContext source",
      403
    );
  }

  if (expectedWorkspaceId !== undefined) {
    if (typeof expectedWorkspaceId !== "string" || expectedWorkspaceId.trim().length === 0) {
      throw new ContextAuthorizationError(
        "MISSING_TENANT_SCOPE",
        "SECURITY_VIOLATION: Resource workspaceId cannot be null or empty",
        403
      );
    }

    if (candidate.workspaceId !== expectedWorkspaceId) {
      throw new ContextAuthorizationError(
        "CROSS_TENANT_ACCESS_DENIED",
        "SECURITY_VIOLATION: Cross-tenant workspace mismatch",
        403
      );
    }
  }

  return candidate;
}

/**
 * Verifies runtime capability provenance and structural invariants of `PlatformAdminContext`.
 * Rejects plain objects, forged `Object.freeze()` lookalikes, and `TenantContext`.
 */
export function assertPlatformAdminContext(value: unknown): PlatformAdminContext {
  if (typeof value !== "object" || value === null) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: PlatformAdminContext is required and cannot be null or primitive",
      403
    );
  }

  if (VERIFIED_TENANT_CONTEXTS.has(value)) {
    throw new ContextAuthorizationError(
      "CONTEXT_KIND_MISMATCH",
      "SECURITY_VIOLATION: TenantContext cannot be escalated to PlatformAdminContext",
      403
    );
  }

  if (!VERIFIED_PLATFORM_ADMIN_CONTEXTS.has(value) || !Object.isFrozen(value)) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: PlatformAdminContext failed runtime provenance capability verification",
      403
    );
  }

  const candidate = value as PlatformAdminContext;
  if (
    candidate.kind !== "PLATFORM_ADMIN" ||
    typeof candidate.actorId !== "string" ||
    candidate.actorId.trim().length === 0
  ) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Malformed PlatformAdminContext",
      403
    );
  }

  return candidate;
}

/**
 * Convenience guard for ordinary tenant services enforcing that both a valid
 * `TenantContext` and an explicit non-null resource `workspaceId` match.
 */
export function assertTenantWorkspaceScope(
  ctx: unknown,
  resourceWorkspaceId: string | null | undefined
): TenantContext {
  if (typeof resourceWorkspaceId !== "string" || resourceWorkspaceId.trim().length === 0) {
    throw new ContextAuthorizationError(
      "MISSING_TENANT_SCOPE",
      "SECURITY_VIOLATION: Missing or null workspaceId cannot bypass tenant isolation",
      403
    );
  }

  return assertTenantContext(ctx, resourceWorkspaceId);
}

export interface VerifiedSystemAccountSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly channel: Channel;
  readonly displayName: string;
  readonly externalSellerId: string;
  readonly status: AccountStatus;
  readonly isActive: boolean;
  readonly syncEnabled: boolean;
  readonly ownerId: string;
  readonly ownerStatus: UserStatus;
}

export interface SystemAccountEligibility {
  readonly isOwnerActive: boolean;
  readonly isAccountActive: boolean;
  readonly isAccountConnected: boolean;
  readonly isSyncEnabled: boolean;
  readonly isEligibleForOutboundSync: boolean;
  readonly isOperationalForWebhook: boolean;
}

export interface ResolvedSystemAccountContextResult {
  readonly tenantContext: TenantContext;
  readonly account: VerifiedSystemAccountSummary;
  readonly eligibility: SystemAccountEligibility;
}

const FORBIDDEN_SYSTEM_RESOLUTION_INPUT_KEYS = [
  "workspaceId",
  "tenantId",
  "ownerId",
  "actorId",
  "userId",
  "source",
  "kind",
] as const;

/**
 * Package-internal DB-backed `SYSTEM_VERIFIED_ACCOUNT` context resolver (Batch 6).
 *
 * Strictly NOT exported from `transactions/index.ts`, `@oms/database`, or `@oms/database/server-auth`.
 * Derives `workspaceId` exclusively from the persisted PostgreSQL `MarketplaceAccount` record and
 * separates identity provenance verification (`tenantContext`) from operation eligibility (`eligibility`).
 */
export async function resolveSystemAccountContextInternal(input: {
  marketplaceAccountId: string;
  tx?: Prisma.TransactionClient;
}): Promise<ResolvedSystemAccountContextResult> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Account system resolution input must be an object",
      403
    );
  }

  const inputRecord = input as Record<string, unknown>;
  for (const forbidden of FORBIDDEN_SYSTEM_RESOLUTION_INPUT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(inputRecord, forbidden)) {
      throw new ContextAuthorizationError(
        "INVALID_CONTEXT_PROVENANCE",
        `SECURITY_VIOLATION: Caller-supplied "${forbidden}" is forbidden when resolving system account context`,
        403
      );
    }
  }

  const marketplaceAccountId = assertNonEmptyIdentifier(
    input.marketplaceAccountId,
    "marketplaceAccountId"
  );

  const client = input.tx ?? prisma;
  const record = await client.marketplaceAccount.findFirst({
    where: { id: marketplaceAccountId },
    select: {
      id: true,
      workspaceId: true,
      channel: true,
      displayName: true,
      externalSellerId: true,
      status: true,
      isActive: true,
      syncEnabled: true,
      workspace: {
        select: {
          id: true,
          ownerId: true,
          owner: {
            select: {
              id: true,
              role: true,
              status: true,
            },
          },
        },
      },
    },
  });

  if (!record || !record.workspace || !record.workspace.owner) {
    throw new ContextAuthorizationError(
      "SYSTEM_ACCOUNT_NOT_FOUND",
      "Marketplace account not found for verified system context resolution",
      404
    );
  }

  if (
    record.workspace.id !== record.workspaceId ||
    record.workspace.owner.id !== record.workspace.ownerId
  ) {
    throw new ContextAuthorizationError(
      "WORKSPACE_OWNERSHIP_MISMATCH",
      "SECURITY_VIOLATION: Marketplace account workspace/owner linkage mismatch",
      403
    );
  }

  const isOwnerActive =
    record.workspace.owner.role === "BUSINESS_OWNER" &&
    record.workspace.owner.status === "ACTIVE";
  const isAccountActive = record.isActive === true;
  const isAccountConnected = record.status === "CONNECTED";
  const isSyncEnabled = record.syncEnabled === true;

  const tenantContext = mintTenantContext({
    workspaceId: record.workspaceId,
    actorId: null,
    source: "SYSTEM_VERIFIED_ACCOUNT",
  });

  return {
    tenantContext,
    account: Object.freeze({
      id: record.id,
      workspaceId: record.workspaceId,
      channel: record.channel,
      displayName: record.displayName,
      externalSellerId: record.externalSellerId,
      status: record.status,
      isActive: record.isActive,
      syncEnabled: record.syncEnabled,
      ownerId: record.workspace.owner.id,
      ownerStatus: record.workspace.owner.status,
    }),
    eligibility: Object.freeze({
      isOwnerActive,
      isAccountActive,
      isAccountConnected,
      isSyncEnabled,
      isEligibleForOutboundSync:
        isOwnerActive && isAccountActive && isAccountConnected && isSyncEnabled,
      isOperationalForWebhook:
        isOwnerActive && isAccountActive && isAccountConnected && isSyncEnabled,
    }),
  };
}

/**
 * Package-internal guard enforcing full outbound synchronization eligibility immediately
 * before executing or scheduling outbound sync operations.
 */
export function assertSystemAccountEligibleForOutboundSyncInternal(
  resolved: ResolvedSystemAccountContextResult
): ResolvedSystemAccountContextResult {
  assertTenantContext(resolved.tenantContext, resolved.account.workspaceId);

  if (!resolved.eligibility.isOwnerActive) {
    throw new ContextAuthorizationError(
      "ACCOUNT_SUSPENDED",
      "Workspace business owner is suspended or inactive; outbound sync is blocked",
      403
    );
  }

  if (
    !resolved.eligibility.isAccountActive ||
    !resolved.eligibility.isAccountConnected ||
    !resolved.eligibility.isSyncEnabled
  ) {
    throw new ContextAuthorizationError(
      "SYSTEM_ACCOUNT_INELIGIBLE",
      "Marketplace account is inactive, disconnected, or sync-disabled for outbound synchronization",
      403
    );
  }

  return resolved;
}

export interface WorkerExecutionContext {
  readonly kind: "INTERNAL_WORKER";
  readonly workerId: string;
}

const VERIFIED_INTERNAL_WORKER_CONTEXTS = new WeakSet<object>();

/**
 * Package-internal worker context minter (Phase 3.3 Batch 2).
 *
 * Strictly NOT exported from `transactions/index.ts`, `@oms/database`, or `@oms/database/server-auth`.
 * Exposed solely via `@oms/database/worker-internal` and requires `OMS_WORKER_RUNTIME === "1"`.
 */
export function mintInternalWorkerContextInternal(input: {
  workerId: string;
}): WorkerExecutionContext {
  if (process.env.OMS_WORKER_RUNTIME !== "1") {
    throw new ContextAuthorizationError(
      "WORKER_RUNTIME_REQUIRED",
      "SECURITY_VIOLATION: Internal worker context requires OMS_WORKER_RUNTIME=1",
      403
    );
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Worker context input must be a plain object",
      403
    );
  }
  const workerId = assertNonEmptyIdentifier(input.workerId, "workerId");
  const ctx: WorkerExecutionContext = Object.freeze({
    kind: "INTERNAL_WORKER",
    workerId,
  });
  VERIFIED_INTERNAL_WORKER_CONTEXTS.add(ctx);
  return ctx;
}

export function isWorkerExecutionContext(ctx: unknown): ctx is WorkerExecutionContext {
  return (
    typeof ctx === "object" &&
    ctx !== null &&
    VERIFIED_INTERNAL_WORKER_CONTEXTS.has(ctx) &&
    (ctx as WorkerExecutionContext).kind === "INTERNAL_WORKER"
  );
}

export function assertWorkerExecutionContext(ctx: unknown): WorkerExecutionContext {
  if (!isWorkerExecutionContext(ctx)) {
    if (isTenantContext(ctx) || isPlatformAdminContext(ctx)) {
      throw new ContextAuthorizationError(
        "CONTEXT_KIND_MISMATCH",
        "SECURITY_VIOLATION: Internal worker execution requires WorkerExecutionContext",
        403
      );
    }
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "SECURITY_VIOLATION: Unverified or forged WorkerExecutionContext",
      403
    );
  }
  return ctx;
}
