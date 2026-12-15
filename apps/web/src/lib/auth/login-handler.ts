import { randomUUID } from "node:crypto";
import { loginSchema, type LoginInput } from "@oms/shared";
import { getMissingServerAuthEnvVars } from "../env/auth-env";

export interface LoginActionResult {
  success: boolean;
  message?: string;
  error?: string;
  redirectUrl?: string;
}

export interface LoginUserRecord {
  id: string;
  authUserId: string;
  email: string;
  fullName: string;
  role: "PLATFORM_ADMIN" | "BUSINESS_OWNER" | string;
  status: "ACTIVE" | "SUSPENDED" | string;
  workspace: { id: string } | null;
}

export interface LoginHandlerDeps {
  getClientIp: () => Promise<string>;
  checkRateLimit: (input: { email: string; clientIp: string; type: "LOGIN" }) => Promise<{
    allowed: boolean;
    retryAfterSeconds?: number;
  }>;
  recordFailedAttempt: (input: { email: string; clientIp: string; type: "LOGIN" }) => Promise<void>;
  resetRateLimit: (input: { email: string; clientIp: string; type: "LOGIN" }) => Promise<void>;
  signInWithPassword: (input: { email: string; password: string }) => Promise<{
    user: {
      id: string;
      email?: string | null;
      user_metadata?: Record<string, unknown> | null;
      app_metadata?: Record<string, unknown> | null;
    } | null;
    error: {
      message?: string;
      name?: string;
      status?: number;
      code?: string;
    } | null;
  }>;
  signOutLocal: () => Promise<void>;
  findUserByAuthId: (authUserId: string) => Promise<LoginUserRecord | null>;
  findUserByEmail: (email: string) => Promise<LoginUserRecord | null>;
  provisionBusinessOwner: (input: {
    authUserId: string;
    email: string;
    fullName: string;
    businessName: string;
    mobileNumber?: string;
  }) => Promise<{ userId: string }>;
  setInactivityCookie: (authUserId: string) => Promise<void>;
  deleteInactivityCookie: () => Promise<void>;
  logAuditEvent: (input: {
    actorId: string;
    workspaceId?: string;
    action: string;
    resource: string;
    resourceId: string;
  }) => Promise<void>;
  env?: Record<string, string | undefined>;
  logger?: {
    error: (message: string) => void;
    warn: (message: string) => void;
  };
}

const TRANSIENT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "ECONNRESET",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "unexpected_failure",
]);

const TRANSIENT_MESSAGE_PATTERNS = [
  /fetch failed/i,
  /network request failed/i,
  /network error/i,
  /econnrefused/i,
  /etimedout/i,
  /econnreset/i,
  /service unavailable/i,
  /bad gateway/i,
  /gateway timeout/i,
  /too many requests/i,
];

/**
 * Redacts connection strings, URL userinfo credentials, JWTs, Bearer/Basic headers,
 * and JSON or key/value secrets before diagnostic strings can ever reach logs.
 */
export function sanitizeLoginDiagnosticMessage(rawMsg: string): string {
  return rawMsg
    .replace(/(?:postgres(?:ql)?|mysql|redis(?:s)?|mongodb(?:\+srv)?):\/\/[^\s'"]+/gi, "[REDACTED_DSN]")
    .replace(/(https?:\/\/)[^:@/\s]+:[^@/\s]+@/gi, "$1[REDACTED]@")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]")
    .replace(/\b(Bearer|Basic|Token)\s+\S+/gi, "$1 [REDACTED]")
    .replace(
      /("(?:password|passwd|pwd|secret|token|access_token|refresh_token|id_token|api_?key|apikey|authorization|cookie|set-cookie|service_?role_?key)"\s*:\s*)"[^"]*"/gi,
      '$1"[REDACTED]"'
    )
    .replace(
      /\b(password|passwd|pwd|secret|token|access_token|refresh_token|id_token|api_?key|apikey|authorization|cookie|set-cookie|service_?role_?key)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      "$1$2[REDACTED]"
    )
    .slice(0, 200);
}

export function extractSafeErrorDiagnostic(err: unknown): {
  name: string | null;
  code: string | null;
  status: number | null;
  message: string;
} {
  if (err && typeof err === "object") {
    const maybeCode = (err as { code?: unknown }).code;
    const maybeName = (err as { name?: unknown }).name;
    const maybeStatus = (err as { status?: unknown }).status;
    const rawMsg =
      err instanceof Error
        ? err.message
        : typeof (err as { message?: unknown }).message === "string"
          ? ((err as { message: string }).message)
          : typeof maybeName === "string"
            ? maybeName
            : "Unknown error";

    return {
      name: typeof maybeName === "string" ? maybeName.slice(0, 80) : err instanceof Error ? err.name : null,
      code:
        typeof maybeCode === "string" || typeof maybeCode === "number"
          ? String(maybeCode).slice(0, 80)
          : null,
      status: typeof maybeStatus === "number" && Number.isFinite(maybeStatus) ? maybeStatus : null,
      message: sanitizeLoginDiagnosticMessage(rawMsg),
    };
  }
  return { name: null, code: null, status: null, message: "Unknown internal error" };
}

export function isTransientAuthProviderError(
  err: { message?: string; name?: string; status?: number; code?: string } | null | undefined
): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  if (err.name === "AuthRetryableFetchError" || err.name === "AuthUnknownError") {
    return true;
  }
  if (typeof err.status === "number" && (err.status === 0 || err.status >= 500 || err.status === 429)) {
    return true;
  }
  if (typeof err.code === "string" && TRANSIENT_ERROR_CODES.has(err.code)) {
    return true;
  }
  if (typeof err.message === "string") {
    return TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(err.message!));
  }
  return false;
}

function logStructuredLoginError(
  logger: { error: (msg: string) => void },
  event: string,
  correlationId: string,
  details: Record<string, unknown>
): void {
  logger.error(
    JSON.stringify({
      event,
      correlationId,
      ...details,
    })
  );
}

/**
 * Pure, unit-testable login orchestrator used by `loginAction`.
 * Guarantees:
 * - Genuine Supabase auth failures return non-enumerating `"Invalid email address or password."`.
 * - Prisma / DB / config / role-mapping errors fail closed with a safe system error (never `"Invalid email address or password."`).
 * - PLATFORM_ADMIN accounts are never sent through `provisionBusinessOwner`.
 */
export async function executeLogin(
  input: LoginInput,
  deps: LoginHandlerDeps
): Promise<LoginActionResult> {
  const logger = deps.logger ?? {
    error: (msg: string) => console.error(msg),
    warn: (msg: string) => console.warn(msg),
  };

  let validated: { email: string; password: string };
  try {
    validated = await loginSchema.validate(input);
  } catch (err) {
    if (err && typeof err === "object" && "errors" in err && Array.isArray((err as { errors: unknown[] }).errors)) {
      return {
        success: false,
        error: String((err as { errors: unknown[] }).errors[0] || "Please enter your email address and password."),
      };
    }
    return {
      success: false,
      error: "Please enter a valid email address and password.",
    };
  }

  const env = deps.env ?? process.env;
  const missingEnv = getMissingServerAuthEnvVars(env);
  if (missingEnv.length > 0) {
    const correlationId = randomUUID();
    logStructuredLoginError(logger, "LOGIN_CONFIG_MISSING", correlationId, {
      missingEnv,
    });
    return {
      success: false,
      error: `Sign-in service configuration is incomplete. Please contact platform support. (Ref: ${correlationId})`,
    };
  }

  const clientIp = await deps.getClientIp().catch(() => "unknown_source");

  try {
    const rateLimitCheck = await deps.checkRateLimit({
      email: validated.email,
      clientIp,
      type: "LOGIN",
    });

    if (!rateLimitCheck.allowed) {
      const retryMinutes = Math.max(1, Math.ceil((rateLimitCheck.retryAfterSeconds || 900) / 60));
      return {
        success: false,
        error: `Too many failed login attempts. Please wait ${retryMinutes} minutes before trying again.`,
      };
    }
  } catch (rateErr) {
    const correlationId = randomUUID();
    const diag = extractSafeErrorDiagnostic(rateErr);
    logStructuredLoginError(logger, "LOGIN_RATE_LIMIT_DB_ERROR", correlationId, {
      errorName: diag.name,
      errorCode: diag.code,
      status: diag.status,
    });
    return {
      success: false,
      error: `Unable to complete sign-in due to a temporary system issue. Please try again later. (Ref: ${correlationId})`,
    };
  }

  let authResult: Awaited<ReturnType<LoginHandlerDeps["signInWithPassword"]>>;
  try {
    authResult = await deps.signInWithPassword({
      email: validated.email,
      password: validated.password,
    });
  } catch (authErr) {
    const correlationId = randomUUID();
    const diag = extractSafeErrorDiagnostic(authErr);
    logStructuredLoginError(logger, "LOGIN_AUTH_PROVIDER_ERROR", correlationId, {
      errorName: diag.name,
      errorCode: diag.code,
      status: diag.status,
    });
    return {
      success: false,
      error: `Authentication service is temporarily unavailable. Please try again later. (Ref: ${correlationId})`,
    };
  }

  if (authResult.error && isTransientAuthProviderError(authResult.error)) {
    const correlationId = randomUUID();
    const diag = extractSafeErrorDiagnostic(authResult.error);
    logStructuredLoginError(logger, "LOGIN_AUTH_PROVIDER_ERROR", correlationId, {
      errorName: diag.name,
      errorCode: diag.code,
      status: diag.status,
    });
    return {
      success: false,
      error: `Authentication service is temporarily unavailable. Please try again later. (Ref: ${correlationId})`,
    };
  }

  if (authResult.error || !authResult.user) {
    try {
      await deps.recordFailedAttempt({
        email: validated.email,
        clientIp,
        type: "LOGIN",
      });
    } catch (recErr) {
      logger.warn(`[Login Rate Limit Record Error] ${extractSafeErrorDiagnostic(recErr).message}`);
    }

    return {
      success: false,
      error: "Invalid email address or password.",
    };
  }

  const authUser = authResult.user;
  let user: LoginUserRecord | null = null;
  try {
    user = await deps.findUserByAuthId(authUser.id);
  } catch (dbErr) {
    const correlationId = randomUUID();
    const diag = extractSafeErrorDiagnostic(dbErr);
    logStructuredLoginError(logger, "LOGIN_USER_LOOKUP_DB_ERROR", correlationId, {
      authUserId: authUser.id,
      errorName: diag.name,
      errorCode: diag.code,
      status: diag.status,
    });
    await deps.signOutLocal().catch(() => {});
    return {
      success: false,
      error: `Unable to complete sign-in due to a temporary system configuration issue. Please try again later. (Ref: ${correlationId})`,
    };
  }

  // Missing user by authUserId: check DB by email BEFORE any provisioning fallback so Platform Admins
  // or unmapped identities are NEVER routed into Business Owner auto-provisioning.
  if (!user) {
    try {
      const normalizedEmail = (authUser.email || validated.email).trim().toLowerCase();
      const existingByEmail = await deps.findUserByEmail(normalizedEmail);

      if (existingByEmail) {
        const correlationId = randomUUID();
        logStructuredLoginError(logger, "LOGIN_AUTH_ID_MISMATCH", correlationId, {
          authUserId: authUser.id,
          matchedUserRole: existingByEmail.role,
        });
        await deps.signOutLocal().catch(() => {});
        return {
          success: false,
          error: `Your account mapping could not be verified. Please contact platform support. (Ref: ${correlationId})`,
        };
      }

      const meta = authUser.user_metadata ?? {};
      const appRole = authUser.app_metadata?.role;
      const businessName = typeof meta.businessName === "string" ? meta.businessName.trim() : "";

      if (appRole === "PLATFORM_ADMIN" || !businessName) {
        const correlationId = randomUUID();
        logStructuredLoginError(logger, "LOGIN_UNPROVISIONED_ACCOUNT", correlationId, {
          authUserId: authUser.id,
          hasBusinessNameMeta: Boolean(businessName),
        });
        await deps.signOutLocal().catch(() => {});
        return {
          success: false,
          error: `Your application account is not provisioned. Please contact platform support. (Ref: ${correlationId})`,
        };
      }

      const fullName =
        (typeof meta.fullName === "string" && meta.fullName.trim()) ||
        normalizedEmail.split("@")[0] ||
        "Business Owner";
      const mobileNumber = typeof meta.mobileNumber === "string" ? meta.mobileNumber : undefined;

      await deps.provisionBusinessOwner({
        authUserId: authUser.id,
        email: normalizedEmail,
        fullName,
        businessName,
        mobileNumber,
      });

      user = await deps.findUserByAuthId(authUser.id);
    } catch (provErr) {
      const correlationId = randomUUID();
      const diag = extractSafeErrorDiagnostic(provErr);
      logStructuredLoginError(logger, "LOGIN_PROVISIONING_FAILURE", correlationId, {
        authUserId: authUser.id,
        errorName: diag.name,
        errorCode: diag.code,
        status: diag.status,
      });
      await deps.signOutLocal().catch(() => {});
      return {
        success: false,
        error: `Unable to complete account setup. Please contact platform support. (Ref: ${correlationId})`,
      };
    }
  }

  if (!user) {
    const correlationId = randomUUID();
    logStructuredLoginError(logger, "LOGIN_USER_MISSING_AFTER_PROVISIONING", correlationId, {
      authUserId: authUser.id,
    });
    await deps.signOutLocal().catch(() => {});
    return {
      success: false,
      error: `Account verification failed. Please contact platform support. (Ref: ${correlationId})`,
    };
  }

  if (user.status === "SUSPENDED") {
    await deps.signOutLocal().catch(() => {});
    await deps.deleteInactivityCookie().catch(() => {});
    return {
      success: false,
      error: "Your account has been suspended. Please contact platform support.",
    };
  }

  try {
    await deps.resetRateLimit({
      email: validated.email,
      clientIp,
      type: "LOGIN",
    });
  } catch (resetErr) {
    logger.warn(`[Login Rate Limit Reset Error] ${extractSafeErrorDiagnostic(resetErr).message}`);
  }

  if (user.role === "PLATFORM_ADMIN") {
    if (user.workspace !== null) {
      const correlationId = randomUUID();
      logStructuredLoginError(logger, "LOGIN_PLATFORM_ADMIN_WORKSPACE_VIOLATION", correlationId, {
        userId: user.id,
      });
      await deps.signOutLocal().catch(() => {});
      await deps.deleteInactivityCookie().catch(() => {});
      return {
        success: false,
        error: `Administrator account configuration error. Please contact platform support. (Ref: ${correlationId})`,
      };
    }
  } else if (user.role === "BUSINESS_OWNER") {
    if (!user.workspace) {
      const resolvedUserId = user.id;
      try {
        const businessName =
          (typeof authUser.user_metadata?.businessName === "string" &&
            authUser.user_metadata.businessName.trim()) ||
          `${user.fullName}'s Workspace`;
        await deps.provisionBusinessOwner({
          authUserId: authUser.id,
          email: user.email,
          fullName: user.fullName,
          businessName,
        });
        user = await deps.findUserByAuthId(authUser.id);
      } catch (wsErr) {
        const correlationId = randomUUID();
        const diag = extractSafeErrorDiagnostic(wsErr);
        logStructuredLoginError(logger, "LOGIN_WORKSPACE_RECOVERY_ERROR", correlationId, {
          userId: resolvedUserId,
          errorName: diag.name,
          errorCode: diag.code,
          status: diag.status,
        });
        await deps.signOutLocal().catch(() => {});
        return {
          success: false,
          error: `Unable to initialize your workspace. Please try again later. (Ref: ${correlationId})`,
        };
      }
    }
    if (!user?.workspace) {
      const correlationId = randomUUID();
      logStructuredLoginError(logger, "LOGIN_WORKSPACE_MISSING", correlationId, {
        authUserId: authUser.id,
      });
      await deps.signOutLocal().catch(() => {});
      return {
        success: false,
        error: `Workspace provisioning incomplete. Please contact platform support. (Ref: ${correlationId})`,
      };
    }
  } else {
    const correlationId = randomUUID();
    logStructuredLoginError(logger, "LOGIN_UNKNOWN_ROLE", correlationId, {
      userId: user.id,
      role: user.role,
    });
    await deps.signOutLocal().catch(() => {});
    return {
      success: false,
      error: `Account role is invalid. Please contact platform support. (Ref: ${correlationId})`,
    };
  }

  try {
    await deps.setInactivityCookie(authUser.id);
  } catch (cookieErr) {
    logger.warn(
      `Could not set inactivity stamp on login: ${extractSafeErrorDiagnostic(cookieErr).message}`
    );
  }

  await deps
    .logAuditEvent({
      actorId: user.id,
      workspaceId: user.workspace?.id,
      action: "USER_LOGGED_IN",
      resource: "User",
      resourceId: user.id,
    })
    .catch(() => {});

  const defaultRedirect = user.role === "PLATFORM_ADMIN" ? "/admin" : "/";
  return {
    success: true,
    message: "Authentication successful.",
    redirectUrl: defaultRedirect,
  };
}
