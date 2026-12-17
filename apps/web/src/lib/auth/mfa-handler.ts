export interface MfaFactorSummary {
  id: string;
  friendlyName: string;
  status: "verified" | "unverified";
  createdAt?: string;
}

export interface MfaOverview {
  currentLevel: "aal1" | "aal2" | null;
  nextLevel: "aal1" | "aal2" | null;
  verifiedTotpFactors: MfaFactorSummary[];
  unverifiedTotpFactors: MfaFactorSummary[];
}

export interface MfaOverviewResult {
  ok: boolean;
  overview?: MfaOverview;
  error?: string;
}

export interface EnrollMfaTotpResult {
  ok: boolean;
  factorId?: string;
  friendlyName?: string;
  qrCode?: string;
  secret?: string;
  uri?: string;
  verified?: false;
  error?: string;
}

export interface VerifyMfaTotpResult {
  ok: boolean;
  currentLevel?: "aal2";
  redirectUrl?: string;
  error?: string;
}

export interface UnenrollMfaTotpResult {
  ok: boolean;
  removedFactorId?: string;
  error?: string;
}

export interface MfaSessionActor {
  userId: string;
  supabaseUserId: string;
  workspaceId?: string;
  role: "PLATFORM_ADMIN" | "BUSINESS_OWNER" | string;
}

export interface MfaHandlerDeps {
  getActor: () => Promise<MfaSessionActor | null>;
  getAssuranceLevel: () => Promise<{
    currentLevel: "aal1" | "aal2" | null;
    nextLevel: "aal1" | "aal2" | null;
    error: { message?: string } | null;
  }>;
  listFactors: () => Promise<{
    all: Array<{
      id: string;
      factor_type?: string;
      status?: string;
      friendly_name?: string | null;
      created_at?: string;
    }>;
    error: { message?: string } | null;
  }>;
  enrollTotp: (friendlyName: string) => Promise<{
    id: string;
    qrCode: string;
    secret: string;
    uri: string;
    error: { message?: string; code?: string } | null;
  }>;
  challengeAndVerifyTotp: (factorId: string, code: string) => Promise<{
    error: { message?: string; code?: string } | null;
  }>;
  refreshSession?: () => Promise<{ error: { message?: string } | null }>;
  unenrollFactor: (factorId: string) => Promise<{
    error: { message?: string; code?: string } | null;
  }>;
  refreshInactivityStamp: (supabaseUserId: string) => Promise<void>;
  canEnrollInitialBusinessOwnerMfa?: (actor: MfaSessionActor) => Promise<boolean>;
  revalidateSecurityPaths: () => Promise<void> | void;
  logAuditEvent: (input: {
    actorId: string;
    workspaceId?: string;
    action: string;
    resource: string;
    resourceId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
}

const TOTP_CODE_REGEX = /^\d{6}$/;

function normalizeTotpFactorList(
  factors: Array<{
    id: string;
    factor_type?: string;
    status?: string;
    friendly_name?: string | null;
    created_at?: string;
  }>
): { verified: MfaFactorSummary[]; unverified: MfaFactorSummary[] } {
  const verified: MfaFactorSummary[] = [];
  const unverified: MfaFactorSummary[] = [];

  for (const factor of factors) {
    if (factor.factor_type && factor.factor_type !== "totp") {
      continue;
    }
    const summary: MfaFactorSummary = {
      id: factor.id,
      friendlyName: factor.friendly_name?.trim() || "Authenticator App",
      status: factor.status === "verified" ? "verified" : "unverified",
      createdAt: factor.created_at,
    };
    if (summary.status === "verified") {
      verified.push(summary);
    } else {
      unverified.push(summary);
    }
  }

  return { verified, unverified };
}

/**
 * Normalizes a Supabase TOTP `qr_code` string into a safe image data URI for `<img src=...>`.
 * Never uses HTML injection; rejects non-SVG/image payloads cleanly.
 */
export function toSafeQrImageDataUri(rawQrCode: string | undefined | null): string | null {
  if (!rawQrCode || typeof rawQrCode !== "string") {
    return null;
  }
  const trimmed = rawQrCode.trim();
  if (trimmed.startsWith("data:image/svg+xml")) {
    return trimmed;
  }
  if (trimmed.startsWith("<svg")) {
    return `data:image/svg+xml;utf-8,${encodeURIComponent(trimmed)}`;
  }
  return null;
}

export async function executeGetMfaOverview(deps: MfaHandlerDeps): Promise<MfaOverviewResult> {
  const actor = await deps.getActor();
  if (!actor) {
    return { ok: false, error: "Authentication required." };
  }

  if (actor.role !== "PLATFORM_ADMIN") {
    return {
      ok: false,
      error: "Business Owner accounts cannot remove mandatory two-factor authentication.",
    };
  }

  const [aal, factors] = await Promise.all([deps.getAssuranceLevel(), deps.listFactors()]);
  if (aal.error) {
    return { ok: false, error: "Unable to verify MFA assurance level." };
  }
  if (factors.error) {
    return { ok: false, error: "Unable to load enrolled authenticator factors." };
  }

  const { verified, unverified } = normalizeTotpFactorList(factors.all);
  return {
    ok: true,
    overview: {
      currentLevel: aal.currentLevel,
      nextLevel: aal.nextLevel,
      verifiedTotpFactors: verified,
      unverifiedTotpFactors: unverified,
    },
  };
}

export async function executeEnrollTotp(
  rawFriendlyName: string | undefined,
  deps: MfaHandlerDeps
): Promise<EnrollMfaTotpResult> {
  const actor = await deps.getActor();
  if (!actor) {
    return { ok: false, error: "Authentication required." };
  }

  // Inspect assurance level and existing factors (fail closed on provider error).
  const [existingFactors, aal] = await Promise.all([
    deps.listFactors(),
    deps.getAssuranceLevel(),
  ]);
  if (existingFactors.error || aal.error) {
    return {
      ok: false,
      error: "Unable to verify existing authenticator status before enrollment.",
    };
  }

  const { verified, unverified } = normalizeTotpFactorList(existingFactors.all);
  if (actor.role !== "PLATFORM_ADMIN") {
    if (aal.currentLevel === "aal2" || verified.length > 0) {
      return {
        ok: false,
        error: "Business Owner accounts cannot enroll additional authenticator factors.",
      };
    }
    if (deps.canEnrollInitialBusinessOwnerMfa) {
      const eligible = await deps.canEnrollInitialBusinessOwnerMfa(actor);
      if (!eligible) {
        return {
          ok: false,
          error: "Initial two-factor authentication enrollment is only permitted during first-time account onboarding.",
        };
      }
    }
  }

  for (const stale of unverified) {
    await deps.unenrollFactor(stale.id);
  }

  const friendlyName = (rawFriendlyName || "SelloOMS Authenticator").trim().slice(0, 64) || "SelloOMS Authenticator";
  const enrolled = await deps.enrollTotp(friendlyName);

  if (enrolled.error || !enrolled.id || !enrolled.secret || !enrolled.qrCode) {
    return {
      ok: false,
      error: "Failed to enroll TOTP MFA factor. Remove any incomplete authenticator setup and try again.",
    };
  }

  // Strictly log ONLY factorId; never log qrCode, secret, or uri.
  await deps.logAuditEvent({
    actorId: actor.userId,
    workspaceId: actor.workspaceId,
    action: "MFA_ENROLLMENT_INITIATED",
    resource: "User",
    resourceId: actor.userId,
    metadata: { factorId: enrolled.id },
  });

  return {
    ok: true,
    factorId: enrolled.id,
    friendlyName,
    qrCode: enrolled.qrCode,
    secret: enrolled.secret,
    uri: enrolled.uri,
    verified: false,
  };
}

export async function executeVerifyTotp(
  input: { factorId: string; code: string },
  deps: MfaHandlerDeps
): Promise<VerifyMfaTotpResult> {
  const actor = await deps.getActor();
  if (!actor) {
    return { ok: false, error: "Authentication required." };
  }

  if (actor.role !== "PLATFORM_ADMIN") {
    return {
      ok: false,
      error: "Business Owner accounts cannot remove mandatory two-factor authentication.",
    };
  }

  const factorId = typeof input.factorId === "string" ? input.factorId.trim() : "";
  const normalizedCode = typeof input.code === "string" ? input.code.replace(/\s+/g, "") : "";

  if (!factorId) {
    return { ok: false, error: "Authenticator factor is required for verification." };
  }
  if (!TOTP_CODE_REGEX.test(normalizedCode)) {
    return { ok: false, error: "Please enter a valid 6-digit authenticator verification code." };
  }

  const verified = await deps.challengeAndVerifyTotp(factorId, normalizedCode);
  if (verified.error) {
    console.error("[MFA Challenge/Verify Provider Error]", {
      code: verified.error.code ?? null,
      message: verified.error.message ?? null,
    });
    return { ok: false, error: "Invalid TOTP verification code. Please check your authenticator app and try again." };
  }

  // Confirm session reflects AAL2; refresh session if provider didn't immediately update cached JWT claims.
  let aal = await deps.getAssuranceLevel();
  if ((aal.error || aal.currentLevel !== "aal2") && deps.refreshSession) {
    await deps.refreshSession().catch(() => ({ error: null }));
    aal = await deps.getAssuranceLevel();
  }

  if (aal.error || aal.currentLevel !== "aal2") {
    return {
      ok: false,
      error: "Verification succeeded with provider, but AAL2 session upgrade could not be confirmed. Please sign in again.",
    };
  }

  await deps.refreshInactivityStamp(actor.supabaseUserId).catch(() => {});
  await deps.revalidateSecurityPaths();

  // Strictly log ONLY factorId; never log the TOTP code.
  try {
    await deps.logAuditEvent({
      actorId: actor.userId,
      workspaceId: actor.workspaceId,
      action: "MFA_TOTP_VERIFIED",
      resource: "User",
      resourceId: actor.userId,
      metadata: { factorId },
    });
  } catch (auditErr) {
    console.warn("[MFA Audit Error]", auditErr instanceof Error ? auditErr.message : "Audit log failed");
  }

  return {
    ok: true,
    currentLevel: "aal2",
    redirectUrl: actor.role === "PLATFORM_ADMIN" ? "/admin" : "/",
  };
}

export async function executeUnenrollTotp(
  input: { factorId: string },
  deps: MfaHandlerDeps
): Promise<UnenrollMfaTotpResult> {
  const actor = await deps.getActor();
  if (!actor) {
    return { ok: false, error: "Authentication required." };
  }

  if (actor.role !== "PLATFORM_ADMIN") {
    return {
      ok: false,
      error: "Business Owner accounts cannot remove mandatory two-factor authentication.",
    };
  }

  const factorId = typeof input.factorId === "string" ? input.factorId.trim() : "";
  if (!factorId) {
    return { ok: false, error: "Factor identifier is required." };
  }

  const [factors, aal] = await Promise.all([deps.listFactors(), deps.getAssuranceLevel()]);
  if (factors.error || aal.error) {
    return { ok: false, error: "Unable to verify factor status before removal." };
  }

  const target = factors.all.find((f) => f.id === factorId);
  if (!target) {
    return { ok: false, error: "Authenticator factor not found." };
  }

  const isVerified = target.status === "verified";
  // Verified factors can ONLY be removed when the caller holds a verified AAL2 session.
  // Pending/unverified enrollment factors can always be cancelled safely.
  if (isVerified && aal.currentLevel !== "aal2") {
    return {
      ok: false,
      error: "Verify your current authenticator code (AAL2) before removing an active MFA factor.",
    };
  }

  const removed = await deps.unenrollFactor(factorId);
  if (removed.error) {
    return { ok: false, error: "Failed to remove authenticator factor." };
  }

  await deps.revalidateSecurityPaths();
  await deps.logAuditEvent({
    actorId: actor.userId,
    workspaceId: actor.workspaceId,
    action: "MFA_FACTOR_REMOVED",
    resource: "User",
    resourceId: actor.userId,
    metadata: { factorId, wasVerified: isVerified },
  });

  return { ok: true, removedFactorId: factorId };
}
