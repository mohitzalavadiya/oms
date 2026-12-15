import { createClient } from "@supabase/supabase-js";
import { PASSWORD_REQUIREMENTS, forgotPasswordSchema, passwordValidation } from "@oms/shared";
import { prisma } from "../client";
import { logAuditEvent } from "../audit";

/**
 * Platform Admin Provisioning Script (Hardened CLI & Programmatic Module)
 *
 * Usage (compiled Node execution):
 *   node --env-file-if-exists=.env.local packages/database/dist/scripts/provision-platform-admin.js
 *
 * Required environment variables:
 *   - SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)
 *   - SUPABASE_SERVICE_ROLE_KEY (trusted server secret)
 *   - DATABASE_URL
 *   - ADMIN_EMAIL (or PLATFORM_ADMIN_EMAIL)
 *   - ADMIN_PASSWORD (or PLATFORM_ADMIN_PASSWORD)
 *   - ADMIN_NAME (or PLATFORM_ADMIN_NAME, optional, defaults to "System Administrator")
 */

export const PROVISIONER_PROVENANCE_TAG = "provision-platform-admin";
export const PROVISIONER_ROLE = "PLATFORM_ADMIN" as const;

export type ProvisionPlatformAdminStage =
  | "INPUT_VALIDATION"
  | "DB_PRECHECK"
  | "AUTH_LOOKUP"
  | "AUTH_CREATE"
  | "DB_CREATE"
  | "AUDIT_LOG";

export type ProvisionPlatformAdminErrorCode =
  | "CLI_ARGS_FORBIDDEN"
  | "MISSING_CONFIG"
  | "INVALID_CONFIG"
  | "FORBIDDEN_ROLE_OVERRIDE"
  | "FORBIDDEN_WORKSPACE_OVERRIDE"
  | "MISSING_CREDENTIALS"
  | "INVALID_EMAIL"
  | "INVALID_ADMIN_NAME"
  | "WEAK_PASSWORD"
  | "DB_PRECHECK_FAILED"
  | "BUSINESS_OWNER_CONFLICT"
  | "INCOMPATIBLE_USER_ROLE"
  | "EXISTING_PLATFORM_ADMIN_CONFLICT"
  | "AUTH_LOOKUP_FAILED"
  | "EXISTING_UNRELATED_AUTH_CONFLICT"
  | "AUTH_CREATE_FAILED"
  | "DB_CREATE_FAILED_AUTH_ROLLED_BACK"
  | "DB_CREATE_PARTIAL_AUTH_ORPHAN"
  | "DB_RECONCILE_FAILED"
  | "INVARIANT_VIOLATION"
  | "AUDIT_LOG_FAILED";

export interface ProvisioningRecoveryDetails {
  readonly authUserId?: string;
  readonly authRollbackSucceeded?: boolean;
  readonly recoverableOnRetry?: boolean;
}

export class ProvisionPlatformAdminError extends Error {
  readonly code: ProvisionPlatformAdminErrorCode;
  readonly stage: ProvisionPlatformAdminStage;
  readonly details?: ProvisioningRecoveryDetails;

  constructor(
    code: ProvisionPlatformAdminErrorCode,
    stage: ProvisionPlatformAdminStage,
    message: string,
    details?: ProvisioningRecoveryDetails
  ) {
    super(message);
    this.name = "ProvisionPlatformAdminError";
    this.code = code;
    this.stage = stage;
    this.details = details;
  }
}

export interface ProvisioningDbUserRecord {
  id: string;
  authUserId: string;
  email: string;
  fullName?: string;
  role: string;
  status: string;
  passwordChangedAt?: Date | null;
  workspace: { id: string } | null;
}

export interface ProvisioningDbTxClient {
  user: {
    findFirst: (args: {
      where: {
        email?: string;
        authUserId?: string;
        OR?: Array<{ authUserId?: string; email?: string }>;
      };
      select: {
        id: true;
        authUserId: true;
        email: true;
        role: true;
        status: true;
        workspace: { select: { id: true } };
      };
    }) => Promise<ProvisioningDbUserRecord | null>;
    create: (args: {
      data: {
        authUserId: string;
        fullName: string;
        email: string;
        role: "PLATFORM_ADMIN";
        status: "ACTIVE";
        passwordChangedAt: Date;
      };
      select: {
        id: true;
        authUserId: true;
        email: true;
        fullName: true;
        role: true;
        status: true;
        passwordChangedAt: true;
        workspace: { select: { id: true } };
      };
    }) => Promise<ProvisioningDbUserRecord>;
  };
  auditLog: {
    create: (args: {
      data: {
        workspaceId: string | null;
        actorId: string | null;
        action: string;
        resource: string;
        resourceId: string | null;
        metadata?: unknown;
        ipAddress?: string | null;
        userAgent?: string | null;
      };
    }) => Promise<unknown>;
  };
}

export interface ProvisioningPrismaClient {
  user: ProvisioningDbTxClient["user"];
  auditLog: ProvisioningDbTxClient["auditLog"];
  $transaction: <T>(fn: (tx: ProvisioningDbTxClient) => Promise<T>) => Promise<T>;
  $disconnect?: () => Promise<void>;
}

export interface ProvisioningAuthUserRecord {
  id: string;
  email?: string | null;
  created_at?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
}

export interface ProvisioningSupabaseAdminClient {
  auth: {
    admin: {
      listUsers: (params?: {
        page?: number;
        perPage?: number;
      }) => Promise<{
        data: { users: ProvisioningAuthUserRecord[] } | null;
        error: { message: string } | null;
      }>;
      createUser: (attributes: {
        email: string;
        password: string;
        email_confirm: boolean;
        app_metadata?: Record<string, unknown>;
        user_metadata?: Record<string, unknown>;
      }) => Promise<{
        data: { user: ProvisioningAuthUserRecord | null } | null;
        error: { message: string } | null;
      }>;
      deleteUser?: (id: string) => Promise<{
        data: unknown;
        error: { message: string } | null;
      }>;
    };
  };
}

export interface ProvisioningAuditInput {
  workspaceId: null;
  actorId: string;
  action: "PLATFORM_ADMIN_PROVISIONED" | "PLATFORM_ADMIN_RECONCILED";
  resource: "User";
  resourceId: string;
  metadata: Record<string, unknown>;
}

export interface ProvisionPlatformAdminDeps {
  env?: Record<string, string | undefined>;
  argv?: string[];
  prisma?: ProvisioningPrismaClient;
  createSupabaseAdmin?: (url: string, serviceRoleKey: string) => ProvisioningSupabaseAdminClient;
  logAuditEvent?: (params: ProvisioningAuditInput, tx: ProvisioningDbTxClient) => Promise<unknown>;
  now?: () => Date;
  logger?: Pick<Console, "log" | "warn" | "error">;
  disconnectOnExit?: boolean;
}

export interface ProvisionPlatformAdminResult {
  readonly outcome: "CREATED" | "RECONCILED_ORPHAN_AUTH";
  readonly userId: string;
  readonly authUserId: string;
  readonly email: string;
  readonly fullName: string;
  readonly role: "PLATFORM_ADMIN";
  readonly status: "ACTIVE";
  readonly workspaceId: null;
  readonly passwordChangedAt: Date;
}

const STRICT_EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function isValidAdminEmail(email: string): boolean {
  return (
    email.length <= 254 &&
    !email.includes("..") &&
    STRICT_EMAIL_REGEX.test(email) &&
    forgotPasswordSchema.isValidSync({ email })
  );
}

const PLACEHOLDER_HOST_PATTERNS = [
  "your-project",
  "placeholder.supabase.co",
  "example-project",
  "<project-ref>",
];

const PLACEHOLDER_SECRET_VALUES = new Set([
  "your-service-role-key",
  "your_service_role_key",
  "placeholder",
  "changeme",
  "replace-me",
]);

/**
 * Redacts passwords, service-role keys, database URL credentials, Bearer headers,
 * JWT tokens, and raw secret substrings before any error leaves the provisioner.
 */
export function sanitizeProvisioningError(
  err: unknown,
  knownSecrets: ReadonlyArray<string | undefined | null> = []
): string {
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "Unknown provisioning error";

  let sanitized = rawMessage
    .replace(/(postgres(?:ql)?:\/\/)([^@\s]+@)/gi, "$1[REDACTED]@")
    .replace(/\b(Bearer\s+)\S+/gi, "$1[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g, "[REDACTED_JWT]")
    .replace(/(password|secret|token|service[_-]?role[_-]?key)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");

  for (const secret of knownSecrets) {
    if (typeof secret === "string" && secret.trim().length >= 3) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }

  return sanitized.slice(0, 500);
}

function validateSupabaseConfig(
  supabaseUrlRaw: string | undefined,
  serviceRoleKeyRaw: string | undefined,
  knownSecrets: string[]
): { supabaseUrl: string; serviceRoleKey: string } {
  const supabaseUrl = supabaseUrlRaw?.replace(/^['"]+|['"]+$/g, "").trim();
  const serviceRoleKey = serviceRoleKeyRaw?.replace(/^['"]+|['"]+$/g, "").trim();

  if (!supabaseUrl || !serviceRoleKey) {
    throw new ProvisionPlatformAdminError(
      "MISSING_CONFIG",
      "INPUT_VALIDATION",
      "Missing SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) or SUPABASE_SERVICE_ROLE_KEY environment variables."
    );
  }

  knownSecrets.push(serviceRoleKey);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(supabaseUrl);
  } catch {
    throw new ProvisionPlatformAdminError(
      "INVALID_CONFIG",
      "INPUT_VALIDATION",
      "SUPABASE_URL is not a valid URL."
    );
  }

  const isLocalHost =
    parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1";
  if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && isLocalHost)) {
    throw new ProvisionPlatformAdminError(
      "INVALID_CONFIG",
      "INPUT_VALIDATION",
      "SUPABASE_URL must use HTTPS (or HTTP localhost for local testing)."
    );
  }

  const lowerHost = parsedUrl.hostname.toLowerCase();
  if (PLACEHOLDER_HOST_PATTERNS.some((pattern) => lowerHost.includes(pattern))) {
    throw new ProvisionPlatformAdminError(
      "INVALID_CONFIG",
      "INPUT_VALIDATION",
      "SUPABASE_URL still contains a placeholder host value."
    );
  }

  if (
    serviceRoleKey.length < 16 ||
    PLACEHOLDER_SECRET_VALUES.has(serviceRoleKey.toLowerCase())
  ) {
    throw new ProvisionPlatformAdminError(
      "INVALID_CONFIG",
      "INPUT_VALIDATION",
      "SUPABASE_SERVICE_ROLE_KEY is invalid or still set to a placeholder value."
    );
  }

  return { supabaseUrl, serviceRoleKey };
}

function resolveValidatedInputs(
  env: Record<string, string | undefined>,
  argv: string[],
  hasInjectedPrisma: boolean,
  knownSecrets: string[]
): {
  supabaseUrl: string;
  serviceRoleKey: string;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
} {
  if (argv.length > 0) {
    throw new ProvisionPlatformAdminError(
      "CLI_ARGS_FORBIDDEN",
      "INPUT_VALIDATION",
      "Security Violation: Passing administrator credentials or flags via command-line arguments is forbidden. Provide credentials via environment variables."
    );
  }

  if (!hasInjectedPrisma && !env.DATABASE_URL?.trim()) {
    throw new ProvisionPlatformAdminError(
      "MISSING_CONFIG",
      "INPUT_VALIDATION",
      "Missing DATABASE_URL environment variable."
    );
  }
  if (env.DATABASE_URL) {
    knownSecrets.push(env.DATABASE_URL);
  }

  const requestedRole = (env.ADMIN_ROLE ?? env.PLATFORM_ADMIN_ROLE)?.trim();
  if (requestedRole && requestedRole.toUpperCase() !== PROVISIONER_ROLE) {
    throw new ProvisionPlatformAdminError(
      "FORBIDDEN_ROLE_OVERRIDE",
      "INPUT_VALIDATION",
      `Security Violation: ADMIN_ROLE cannot be overridden to "${requestedRole}". Only PLATFORM_ADMIN is permitted.`
    );
  }

  const requestedWorkspace = (env.WORKSPACE_ID ?? env.ADMIN_WORKSPACE_ID)?.trim();
  if (requestedWorkspace) {
    throw new ProvisionPlatformAdminError(
      "FORBIDDEN_WORKSPACE_OVERRIDE",
      "INPUT_VALIDATION",
      "Security Violation: Platform Admin accounts cannot be assigned a workspaceId."
    );
  }

  const { supabaseUrl, serviceRoleKey } = validateSupabaseConfig(
    env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    knownSecrets
  );

  const rawEmail = env.ADMIN_EMAIL || env.PLATFORM_ADMIN_EMAIL;
  const adminPassword = env.ADMIN_PASSWORD || env.PLATFORM_ADMIN_PASSWORD;
  if (adminPassword) {
    knownSecrets.push(adminPassword);
  }

  if (!rawEmail?.trim() || !adminPassword) {
    throw new ProvisionPlatformAdminError(
      "MISSING_CREDENTIALS",
      "INPUT_VALIDATION",
      "Missing required ADMIN_EMAIL (or PLATFORM_ADMIN_EMAIL) or ADMIN_PASSWORD (or PLATFORM_ADMIN_PASSWORD) environment variables."
    );
  }

  const adminEmail = rawEmail.trim().toLowerCase();
  if (!isValidAdminEmail(adminEmail)) {
    throw new ProvisionPlatformAdminError(
      "INVALID_EMAIL",
      "INPUT_VALIDATION",
      "ADMIN_EMAIL must be a valid email address."
    );
  }

  const rawName = env.ADMIN_NAME ?? env.PLATFORM_ADMIN_NAME;
  const adminName = rawName && rawName.trim().length > 0 ? rawName.trim() : "System Administrator";
  if (adminName.length < 2 || adminName.length > 100) {
    throw new ProvisionPlatformAdminError(
      "INVALID_ADMIN_NAME",
      "INPUT_VALIDATION",
      "ADMIN_NAME must be between 2 and 100 characters."
    );
  }

  try {
    passwordValidation.validateSync(adminPassword);
  } catch (pwdErr) {
    const safeReason = sanitizeProvisioningError(pwdErr, knownSecrets);
    throw new ProvisionPlatformAdminError(
      "WEAK_PASSWORD",
      "INPUT_VALIDATION",
      `Security Violation: Admin password does not meet required complexity standards (${safeReason}). Requirements: ${PASSWORD_REQUIREMENTS.join("; ")}`
    );
  }

  return {
    supabaseUrl,
    serviceRoleKey,
    adminEmail,
    adminPassword,
    adminName,
  };
}

function assertCompatibleExistingDbUser(
  user: ProvisioningDbUserRecord,
  adminEmail: string,
  stage: ProvisionPlatformAdminStage
): never {
  if (user.role === "BUSINESS_OWNER" || user.workspace !== null) {
    throw new ProvisionPlatformAdminError(
      "BUSINESS_OWNER_CONFLICT",
      stage,
      `Security Violation: User "${adminEmail}" is linked to an existing BUSINESS_OWNER or workspace (ID: ${user.workspace?.id ?? "assigned"}). Promoting or overwriting a tenant account is forbidden.`
    );
  }

  if (user.role !== PROVISIONER_ROLE) {
    throw new ProvisionPlatformAdminError(
      "INCOMPATIBLE_USER_ROLE",
      stage,
      `Security Violation: User "${adminEmail}" already exists with incompatible role "${user.role}". Refusing automatic conversion.`
    );
  }

  throw new ProvisionPlatformAdminError(
    "EXISTING_PLATFORM_ADMIN_CONFLICT",
    stage,
    `Conflict: A PLATFORM_ADMIN account (${user.id}) already exists for "${adminEmail}". Refusing silent password reset or overwrite; use an explicit reviewed recovery procedure instead.`
  );
}

function hasProvisionerProvenanceMarker(authUser: ProvisioningAuthUserRecord): boolean {
  const appMeta = authUser.app_metadata;
  return (
    typeof appMeta === "object" &&
    appMeta !== null &&
    appMeta.omsProvisionedBy === PROVISIONER_PROVENANCE_TAG &&
    appMeta.omsProvisionedRole === PROVISIONER_ROLE
  );
}

function assertCreatedAdminInvariants(
  user: ProvisioningDbUserRecord,
  expectedAuthUserId: string,
  expectedEmail: string
): Date {
  if (user.authUserId !== expectedAuthUserId || user.email.toLowerCase() !== expectedEmail) {
    throw new ProvisionPlatformAdminError(
      "INVARIANT_VIOLATION",
      "DB_CREATE",
      "Provisioned DB User identity mismatch after transaction."
    );
  }
  if (user.role !== PROVISIONER_ROLE || user.status !== "ACTIVE" || user.workspace !== null) {
    throw new ProvisionPlatformAdminError(
      "INVARIANT_VIOLATION",
      "DB_CREATE",
      "Provisioned Platform Admin violated strict ACTIVE/PLATFORM_ADMIN/workspace=null invariants."
    );
  }
  if (!(user.passwordChangedAt instanceof Date) || Number.isNaN(user.passwordChangedAt.getTime())) {
    throw new ProvisionPlatformAdminError(
      "INVARIANT_VIOLATION",
      "DB_CREATE",
      "Provisioned Platform Admin is missing a valid passwordChangedAt timestamp."
    );
  }
  return user.passwordChangedAt;
}

function resolveReconciledPasswordTimestamp(
  existingAuthUser: ProvisioningAuthUserRecord,
  fallbackNow: Date
): Date {
  if (typeof existingAuthUser.created_at === "string" && existingAuthUser.created_at.trim()) {
    const parsed = new Date(existingAuthUser.created_at);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return fallbackNow;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

async function lookupExistingAuthUserByEmail(
  supabaseAdmin: ProvisioningSupabaseAdminClient,
  adminEmail: string,
  knownSecrets: string[]
): Promise<ProvisioningAuthUserRecord | null> {
  const perPage = 1000;
  const maxPages = 1000;

  for (let page = 1; page <= maxPages; page += 1) {
    let response: Awaited<ReturnType<ProvisioningSupabaseAdminClient["auth"]["admin"]["listUsers"]>>;
    try {
      response = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    } catch (listThrow) {
      throw new ProvisionPlatformAdminError(
        "AUTH_LOOKUP_FAILED",
        "AUTH_LOOKUP",
        `Supabase Auth user lookup failed on page ${page}: ${sanitizeProvisioningError(listThrow, knownSecrets)}`
      );
    }

    if (response.error) {
      throw new ProvisionPlatformAdminError(
        "AUTH_LOOKUP_FAILED",
        "AUTH_LOOKUP",
        `Supabase Auth user lookup returned error on page ${page}: ${sanitizeProvisioningError(response.error.message, knownSecrets)}`
      );
    }

    const batch = response.data?.users ?? [];
    const matched = batch.find((u) => u.email?.trim().toLowerCase() === adminEmail);
    if (matched) {
      return matched;
    }
    if (batch.length === 0 || batch.length < perPage) {
      return null;
    }
  }

  throw new ProvisionPlatformAdminError(
    "AUTH_LOOKUP_FAILED",
    "AUTH_LOOKUP",
    "Supabase Auth user lookup exceeded pagination safety limit."
  );
}

/**
 * Executes fail-closed, non-destructive Platform Admin provisioning.
 * Suitable for both compiled Node CLI execution and deterministic unit testing.
 */
export async function runProvisionPlatformAdmin(
  deps: ProvisionPlatformAdminDeps = {}
): Promise<ProvisionPlatformAdminResult> {
  const env = deps.env ?? process.env;
  const argv = deps.argv ?? process.argv.slice(2);
  const logger = deps.logger ?? console;
  const now = deps.now ?? (() => new Date());
  const db: ProvisioningPrismaClient =
    deps.prisma ?? (prisma as unknown as ProvisioningPrismaClient);
  const createSupabaseAdmin =
    deps.createSupabaseAdmin ??
    ((url: string, key: string) =>
      createClient(url, key, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      }) as unknown as ProvisioningSupabaseAdminClient);
  const writeAudit =
    deps.logAuditEvent ??
    (async (params: ProvisioningAuditInput, tx: ProvisioningDbTxClient) =>
      logAuditEvent({
        ...params,
        prismaClient: tx as unknown as Parameters<typeof logAuditEvent>[0]["prismaClient"],
      }));

  const knownSecrets: string[] = [];

  try {
    const validated = resolveValidatedInputs(
      env,
      argv,
      Boolean(deps.prisma),
      knownSecrets
    );

    const { supabaseUrl, serviceRoleKey, adminEmail, adminPassword, adminName } = validated;
    logger.log(`🔐 Initiating Platform Admin provisioning check for: ${adminEmail}`);

    // 1. Pre-check OMS PostgreSQL BEFORE touching Supabase Auth
    let precheckUser: ProvisioningDbUserRecord | null = null;
    try {
      precheckUser = await db.user.findFirst({
        where: { email: adminEmail },
        select: {
          id: true,
          authUserId: true,
          email: true,
          role: true,
          status: true,
          workspace: { select: { id: true } },
        },
      });
    } catch (precheckErr) {
      throw new ProvisionPlatformAdminError(
        "DB_PRECHECK_FAILED",
        "DB_PRECHECK",
        `Database pre-check failed: ${sanitizeProvisioningError(precheckErr, knownSecrets)}`
      );
    }

    if (precheckUser) {
      assertCompatibleExistingDbUser(precheckUser, adminEmail, "DB_PRECHECK");
    }

    // 2. Lookup Supabase Auth identity without blind create fallback or silent password overwrite
    const supabaseAdmin = createSupabaseAdmin(supabaseUrl, serviceRoleKey);
    const existingAuthUser = await lookupExistingAuthUserByEmail(
      supabaseAdmin,
      adminEmail,
      knownSecrets
    );

    let authUserId: string;
    let outcome: "CREATED" | "RECONCILED_ORPHAN_AUTH" = "CREATED";
    let createdAuthUserInRun = false;
    let passwordEstablishedAt = now();

    if (existingAuthUser) {
      // Check DB by BOTH authUserId and email BEFORE considering orphan reconciliation
      let linkedUser: ProvisioningDbUserRecord | null = null;
      try {
        linkedUser = await db.user.findFirst({
          where: {
            OR: [{ authUserId: existingAuthUser.id }, { email: adminEmail }],
          },
          select: {
            id: true,
            authUserId: true,
            email: true,
            role: true,
            status: true,
            workspace: { select: { id: true } },
          },
        });
      } catch (lookupErr) {
        throw new ProvisionPlatformAdminError(
          "DB_PRECHECK_FAILED",
          "AUTH_LOOKUP",
          `Database identity check failed: ${sanitizeProvisioningError(lookupErr, knownSecrets)}`
        );
      }

      if (linkedUser) {
        assertCompatibleExistingDbUser(linkedUser, adminEmail, "AUTH_LOOKUP");
      }

      if (!hasProvisionerProvenanceMarker(existingAuthUser)) {
        throw new ProvisionPlatformAdminError(
          "EXISTING_UNRELATED_AUTH_CONFLICT",
          "AUTH_LOOKUP",
          `Security Conflict: Existing Supabase Auth identity "${existingAuthUser.id}" for "${adminEmail}" was not created by provision-platform-admin. Refusing password overwrite or automatic linking.`
        );
      }

      // Safe idempotent orphan reconciliation without calling updateUserById or mutating password
      authUserId = existingAuthUser.id;
      outcome = "RECONCILED_ORPHAN_AUTH";
      passwordEstablishedAt = resolveReconciledPasswordTimestamp(
        existingAuthUser,
        passwordEstablishedAt
      );
      logger.log(
        `ℹ️ Reconciling orphaned provisioned Auth identity without resetting credentials: ${authUserId}`
      );
    } else {
      let createResp: Awaited<
        ReturnType<ProvisioningSupabaseAdminClient["auth"]["admin"]["createUser"]>
      >;
      try {
        createResp = await supabaseAdmin.auth.admin.createUser({
          email: adminEmail,
          password: adminPassword,
          email_confirm: true,
          app_metadata: {
            omsProvisionedBy: PROVISIONER_PROVENANCE_TAG,
            omsProvisionedRole: PROVISIONER_ROLE,
          },
          user_metadata: {
            fullName: adminName,
            role: PROVISIONER_ROLE,
          },
        });
      } catch (createThrow) {
        throw new ProvisionPlatformAdminError(
          "AUTH_CREATE_FAILED",
          "AUTH_CREATE",
          `Failed to create Supabase Auth user: ${sanitizeProvisioningError(createThrow, knownSecrets)}`
        );
      }

      if (createResp.error || !createResp.data?.user?.id) {
        throw new ProvisionPlatformAdminError(
          "AUTH_CREATE_FAILED",
          "AUTH_CREATE",
          `Failed to create Supabase Auth user: ${sanitizeProvisioningError(createResp.error?.message || "Missing Auth user ID", knownSecrets)}`
        );
      }

      authUserId = createResp.data.user.id;
      createdAuthUserInRun = true;
      logger.log(`✅ Supabase Auth identity created successfully: ${authUserId}`);
    }

    // 3. Atomic PostgreSQL creation + AuditLog (never blindly upsert/overwrite)
    try {
      const createdUser = await db.$transaction(async (tx) => {
        const raceUser = await tx.user.findFirst({
          where: {
            OR: [{ authUserId }, { email: adminEmail }],
          },
          select: {
            id: true,
            authUserId: true,
            email: true,
            role: true,
            status: true,
            workspace: { select: { id: true } },
          },
        });

        if (raceUser) {
          assertCompatibleExistingDbUser(raceUser, adminEmail, "DB_CREATE");
        }

        const inserted = await tx.user.create({
          data: {
            authUserId,
            fullName: adminName,
            email: adminEmail,
            role: PROVISIONER_ROLE,
            status: "ACTIVE",
            passwordChangedAt: passwordEstablishedAt,
          },
          select: {
            id: true,
            authUserId: true,
            email: true,
            fullName: true,
            role: true,
            status: true,
            passwordChangedAt: true,
            workspace: { select: { id: true } },
          },
        });

        assertCreatedAdminInvariants(inserted, authUserId, adminEmail);

        const auditRes = await writeAudit(
          {
            workspaceId: null,
            actorId: inserted.id,
            action:
              outcome === "RECONCILED_ORPHAN_AUTH"
                ? "PLATFORM_ADMIN_RECONCILED"
                : "PLATFORM_ADMIN_PROVISIONED",
            resource: "User",
            resourceId: inserted.id,
            metadata: {
              email: adminEmail,
              authUserId,
              role: PROVISIONER_ROLE,
              outcome,
            },
          },
          tx
        );

        if (auditRes === null) {
          throw new ProvisionPlatformAdminError(
            "AUDIT_LOG_FAILED",
            "AUDIT_LOG",
            "Failed to persist mandatory PLATFORM_ADMIN provisioning audit record."
          );
        }

        return inserted;
      });

      const verifiedPasswordChangedAt = assertCreatedAdminInvariants(
        createdUser,
        authUserId,
        adminEmail
      );

      logger.log(`🎉 Platform Admin ${outcome === "RECONCILED_ORPHAN_AUTH" ? "reconciled" : "provisioned"} successfully!`);
      logger.log(`   - Internal User ID: ${createdUser.id}`);
      logger.log(`   - Auth User ID:     ${authUserId}`);
      logger.log(`   - Role:             ${createdUser.role}`);
      logger.log(`   - Status:           ${createdUser.status}`);
      logger.log(`   - Workspace:        None (Strictly enforced: Platform Admin has no workspace)`);

      return {
        outcome,
        userId: createdUser.id,
        authUserId,
        email: adminEmail,
        fullName: createdUser.fullName ?? adminName,
        role: PROVISIONER_ROLE,
        status: "ACTIVE",
        workspaceId: null,
        passwordChangedAt: verifiedPasswordChangedAt,
      };
    } catch (dbErr) {
      const safeDbMessage = sanitizeProvisioningError(dbErr, knownSecrets);

      if (createdAuthUserInRun) {
        let rollbackSucceeded = false;
        if (typeof supabaseAdmin.auth.admin.deleteUser === "function") {
          try {
            const delResp = await supabaseAdmin.auth.admin.deleteUser(authUserId);
            rollbackSucceeded = !delResp?.error;
          } catch {
            rollbackSucceeded = false;
          }
        }

        if (rollbackSucceeded) {
          throw new ProvisionPlatformAdminError(
            "DB_CREATE_FAILED_AUTH_ROLLED_BACK",
            "DB_CREATE",
            `Database provisioning failed (${safeDbMessage}); newly created Supabase Auth identity ${authUserId} was rolled back.`,
            {
              authUserId,
              authRollbackSucceeded: true,
              recoverableOnRetry: false,
            }
          );
        }

        throw new ProvisionPlatformAdminError(
          "DB_CREATE_PARTIAL_AUTH_ORPHAN",
          "DB_CREATE",
          `Database provisioning failed (${safeDbMessage}) and Auth rollback did not complete for ${authUserId}. Re-run with the same credentials to reconcile safely without overwriting passwords.`,
          {
            authUserId,
            authRollbackSucceeded: false,
            recoverableOnRetry: true,
          }
        );
      }

      if (dbErr instanceof ProvisionPlatformAdminError) {
        throw dbErr;
      }

      const reason = isUniqueConstraintError(dbErr)
        ? "Unique database constraint violation during reconciliation"
        : safeDbMessage;
      throw new ProvisionPlatformAdminError(
        "DB_RECONCILE_FAILED",
        "DB_CREATE",
        `Failed to reconcile Platform Admin DB record for ${authUserId}: ${reason}`,
        {
          authUserId,
          recoverableOnRetry: true,
        }
      );
    }
  } catch (err) {
    if (err instanceof ProvisionPlatformAdminError) {
      logger.error(`❌ [${err.stage}:${err.code}] ${sanitizeProvisioningError(err, knownSecrets)}`);
      throw err;
    }
    const safeUnhandled = sanitizeProvisioningError(err, knownSecrets);
    logger.error(`❌ Unexpected provisioning failure: ${safeUnhandled}`);
    throw new ProvisionPlatformAdminError("DB_PRECHECK_FAILED", "DB_PRECHECK", safeUnhandled);
  } finally {
    if (deps.disconnectOnExit !== false && typeof db.$disconnect === "function") {
      try {
        await db.$disconnect();
      } catch {
        // Ignore disconnect cleanup error
      }
    }
  }
}

export async function provisionPlatformAdmin(): Promise<ProvisionPlatformAdminResult> {
  return runProvisionPlatformAdmin({ disconnectOnExit: true });
}

if (require.main === module) {
  runProvisionPlatformAdmin({ disconnectOnExit: true })
    .then(() => {
      process.exit(0);
    })
    .catch(() => {
      process.exit(1);
    });
}
