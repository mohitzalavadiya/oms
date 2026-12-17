"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import { getCurrentSession, requireAuth, type UserSession } from "@/lib/auth/session";
import {
  prisma,
  logAuditEvent,
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
  extractClientIp,
} from "@oms/database";
import {
  AUDIT_ACTIONS,
  strictChangePasswordSchema,
  validateStrictDto,
  extractPartialAccountProfileUpdate,
  type PartialUpdateAccountProfileInput,
  type ChangePasswordInput,
} from "@oms/shared";
import { createClient } from "@/lib/supabase/server";
import {
  createSignedInactivityStamp,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
  MFA_ONBOARDING_COOKIE_NAME,
  verifyMfaOnboardingCookie,
} from "@/lib/auth/inactivity";
import {
  executeEnrollTotp,
  executeGetMfaOverview,
  executeUnenrollTotp,
  executeVerifyTotp,
  type MfaHandlerDeps,
} from "@/lib/auth/mfa-handler";

export interface AccountActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  data?: T;
}

function resolveSupabasePublicConfig(): { url: string; anonKey: string } | null {
  const rawUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const url = rawUrl.replace(/^['"]+|['"]+$/g, "").trim();
  const rawAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  const anonKey = rawAnonKey.replace(/^['"]+|['"]+$/g, "").trim();

  if (
    !url ||
    !anonKey ||
    url === "https://placeholder.supabase.co" ||
    anonKey === "placeholder-anon-key"
  ) {
    return null;
  }

  return { url, anonKey };
}

/**
 * Update personal profile (Full name, mobile number).
 * Strictly server-authorized using verified session and preserves omitted keys untouched.
 */
export async function updateAccountProfileAction(
  input: PartialUpdateAccountProfileInput
): Promise<AccountActionResult> {
  try {
    const session = await requireAuth({ allowExpiredPassword: true, allowUnverifiedMfa: true });

    const updateData = await extractPartialAccountProfileUpdate(input);

    const updatedUser = await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: session.user.id },
        data: updateData,
      });

      await tx.auditLog.create({
        data: {
          actorId: session.user.id,
          workspaceId: session.workspace?.id ?? null,
          action: AUDIT_ACTIONS.ACCOUNT_UPDATED,
          resource: "User",
          resourceId: session.user.id,
          metadata: {
            updatedFields: Object.keys(updateData),
            fullName: updateData.fullName ?? session.user.fullName,
          },
        },
      });

      return user;
    });

    revalidatePath("/settings/account");
    revalidatePath("/");
    revalidatePath("/admin");

    return {
      success: true,
      message: "Account profile updated successfully.",
      data: updatedUser,
    };
  } catch (err: unknown) {
    console.error("[Account Update Error]", err instanceof Error ? err.message : "Validation error");
    if (err && typeof err === "object" && "errors" in err && Array.isArray((err as { errors: unknown[] }).errors)) {
      return {
        success: false,
        error: (err as { errors: string[] }).errors[0],
      };
    }
    return {
      success: false,
      error: "Failed to update account profile.",
    };
  }
}

/**
 * Change account password securely.
 * Verifies currentPassword against Supabase Auth with an ephemeral non-persisting client,
 * throttles repeated incorrect guesses, revokes other device sessions, and refreshes inactivity stamp.
 */
export async function changePasswordAction(
  input: ChangePasswordInput
): Promise<AccountActionResult> {
  try {
    const session = await requireAuth({ allowExpiredPassword: true, allowUnverifiedMfa: true });

    const validated = await validateStrictDto(strictChangePasswordSchema, input);

    let clientIp = "unknown_source";
    try {
      const headerStore = await headers();
      clientIp = extractClientIp(headerStore);
    } catch {
      clientIp = "unknown_source";
    }

    const rateLimitCheck = await checkRateLimit({
      email: session.email,
      clientIp,
      type: "PASSWORD_CHANGE",
    });

    if (!rateLimitCheck.allowed) {
      const retryMinutes = Math.max(1, Math.ceil((rateLimitCheck.retryAfterSeconds || 900) / 60));
      return {
        success: false,
        error: `Too many incorrect current password attempts. Please wait ${retryMinutes} minutes before trying again.`,
      };
    }

    const supabaseConfig = resolveSupabasePublicConfig();
    if (!supabaseConfig) {
      return {
        success: false,
        error: "Authentication service configuration is unavailable.",
      };
    }

    // Verify current password without touching browser session cookies
    const ephemeralSupabase = createSupabaseJsClient(
      supabaseConfig.url,
      supabaseConfig.anonKey,
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
      }
    );

    const { data: verifyData, error: verifyError } =
      await ephemeralSupabase.auth.signInWithPassword({
        email: session.email,
        password: validated.currentPassword,
      });

    if (verifyError || !verifyData.user || verifyData.user.id !== session.supabaseUserId) {
      await recordFailedAttempt({
        email: session.email,
        clientIp,
        type: "PASSWORD_CHANGE",
      });
      return {
        success: false,
        error: "Current password is incorrect.",
      };
    }

    await resetRateLimit({
      email: session.email,
      clientIp,
      type: "PASSWORD_CHANGE",
    });

    const supabase = await createClient();

    const { error: updateError } = await supabase.auth.updateUser({
      password: validated.newPassword,
    });

    if (updateError) {
      return {
        success: false,
        error: "Failed to update password. Please ensure your new password meets security requirements.",
      };
    }

    // Invalidate existing sessions across other devices
    try {
      await supabase.auth.signOut({ scope: "others" });
    } catch {
      // Ignored
    }

    // Refresh inactivity stamp for current device session
    try {
      const cookieStore = await cookies();
      const freshStamp = await createSignedInactivityStamp(session.supabaseUserId);
      cookieStore.set(INACTIVITY_COOKIE_NAME, freshStamp, INACTIVITY_COOKIE_OPTIONS);
    } catch {
      // Ignored if response cookie mutation is unavailable
    }

    await prisma.user.update({
      where: { id: session.user.id },
      data: { passwordChangedAt: new Date() },
    });

    await logAuditEvent({
      actorId: session.user.id,
      workspaceId: session.workspace?.id,
      action: AUDIT_ACTIONS.PASSWORD_CHANGED,
      resource: "User",
      resourceId: session.user.id,
      metadata: {
        passwordVerified: true,
        sessionsRevoked: "others",
      },
    });

    revalidatePath("/settings/account");

    return {
      success: true,
      message: "Password changed successfully. All other active sessions have been signed out.",
    };
  } catch (err: unknown) {
    // Never log raw Yup errors (err.value contains currentPassword/newPassword)
    console.error("[Password Change Error]", err instanceof Error ? err.message : "Password update error");
    if (err && typeof err === "object" && "errors" in err && Array.isArray((err as { errors: unknown[] }).errors)) {
      return {
        success: false,
        error: (err as { errors: string[] }).errors[0],
      };
    }
    return {
      success: false,
      error: "Failed to change password. Please ensure it meets security requirements.",
    };
  }
}

function buildServerMfaDeps(sessionOverride?: UserSession): MfaHandlerDeps {
  return {
    async getActor() {
      const session = sessionOverride ?? (await getCurrentSession());
      if (!session || session.user.status === "SUSPENDED") return null;
      return {
        userId: session.user.id,
        supabaseUserId: session.supabaseUserId,
        workspaceId: session.workspace?.id,
        role: session.user.role,
      };
    },
    async getAssuranceLevel() {
      const supabase = await createClient();
      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error || !data) {
        return {
          currentLevel: null,
          nextLevel: null,
          error: error ?? { message: "Assurance lookup failed" },
        };
      }
      const toAssuranceLevel = (value: unknown): "aal1" | "aal2" | null =>
        value === "aal1" ? "aal1" : value === "aal2" ? "aal2" : null;
      return {
        currentLevel: toAssuranceLevel(data.currentLevel),
        nextLevel: toAssuranceLevel(data.nextLevel),
        error: null,
      };
    },
    async listFactors() {
      const supabase = await createClient();
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error || !data) {
        return { all: [], error: error ?? { message: "Factor listing failed" } };
      }
      return { all: data.all ?? [], error: null };
    },
    async enrollTotp(friendlyName) {
      const supabase = await createClient();
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName,
      });
      if (error || !data) {
        return {
          id: "",
          qrCode: "",
          secret: "",
          uri: "",
          error: error ?? { message: "Enrollment failed" },
        };
      }
      return {
        id: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
        uri: data.totp.uri,
        error: null,
      };
    },
    async challengeAndVerifyTotp(factorId, code) {
      const supabase = await createClient();
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code,
      });
      return { error: error ?? null };
    },
    async refreshSession() {
      const supabase = await createClient();
      const { error } = await supabase.auth.refreshSession();
      return { error: error ?? null };
    },
    async unenrollFactor(factorId) {
      const supabase = await createClient();
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      return { error: error ?? null };
    },
    async refreshInactivityStamp(supabaseUserId) {
      try {
        const cookieStore = await cookies();
        const freshStamp = await createSignedInactivityStamp(supabaseUserId);
        cookieStore.set(INACTIVITY_COOKIE_NAME, freshStamp, INACTIVITY_COOKIE_OPTIONS);
      } catch {
        // Ignored in read-only Server Component render contexts
      }
    },
    async canEnrollInitialBusinessOwnerMfa(actor) {
      const cookieStore = await cookies();
      const onboardingCookie = cookieStore.get(MFA_ONBOARDING_COOKIE_NAME)?.value;
      const hasValidOnboardingCookie = await verifyMfaOnboardingCookie(
        onboardingCookie,
        actor.supabaseUserId
      );
      if (!hasValidOnboardingCookie) {
        return false;
      }

      const [
        nonOnboardingAudit,
        accountCount,
        productCount,
        orderCount,
        warehouseCount,
        settlementImportCount,
      ] = await Promise.all([
        prisma.auditLog.findFirst({
          where: {
            OR: [
              { actorId: actor.userId },
              ...(actor.workspaceId ? [{ workspaceId: actor.workspaceId }] : []),
            ],
            action: {
              notIn: ["USER_REGISTERED", "WORKSPACE_CREATED", "MFA_ENROLLMENT_INITIATED"],
            },
          },
          select: { id: true },
        }),
        actor.workspaceId
          ? prisma.marketplaceAccount.count({ where: { workspaceId: actor.workspaceId } })
          : Promise.resolve(0),
        actor.workspaceId
          ? prisma.product.count({ where: { workspaceId: actor.workspaceId } })
          : Promise.resolve(0),
        actor.workspaceId
          ? prisma.order.count({ where: { workspaceId: actor.workspaceId } })
          : Promise.resolve(0),
        actor.workspaceId
          ? prisma.warehouse.count({ where: { workspaceId: actor.workspaceId } })
          : Promise.resolve(0),
        actor.workspaceId
          ? prisma.settlementImportBatch.count({ where: { workspaceId: actor.workspaceId } })
          : Promise.resolve(0),
      ]);

      if (
        nonOnboardingAudit ||
        accountCount > 0 ||
        productCount > 0 ||
        orderCount > 0 ||
        warehouseCount > 0 ||
        settlementImportCount > 0
      ) {
        return false;
      }
      return true;
    },
    revalidateSecurityPaths() {
      try {
        revalidatePath("/settings/account");
        revalidatePath("/admin");
        revalidatePath("/");
      } catch {
        // Ignored if called outside request mutation context
      }
    },
    async logAuditEvent(entry) {
      await logAuditEvent(entry);
    },
  };
}

export async function getMfaOverviewAction(sessionOverride?: UserSession) {
  return executeGetMfaOverview(buildServerMfaDeps(sessionOverride));
}

export async function getMfaAssuranceStatusAction() {
  const res = await executeGetMfaOverview(buildServerMfaDeps());
  if (!res.ok || !res.overview) {
    return { ok: false as const, error: res.error || "Unable to verify MFA assurance level." };
  }
  return {
    ok: true as const,
    currentLevel: res.overview.currentLevel,
    nextLevel: res.overview.nextLevel,
  };
}

export async function enrollMfaTotpAction(friendlyName = "SelloOMS Authenticator") {
  return executeEnrollTotp(friendlyName, buildServerMfaDeps());
}

export async function verifyMfaTotpAction(factorId: string, code: string) {
  try {
    const res = await executeVerifyTotp({ factorId, code }, buildServerMfaDeps());
    if (res.ok) {
      try {
        const cookieStore = await cookies();
        cookieStore.delete(MFA_ONBOARDING_COOKIE_NAME);
      } catch {
        // Ignored
      }
    }
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "MFA verification error";
    const name = err instanceof Error ? err.name : "UnknownError";
    console.error("[MFA Verify Action Exception]", { name, msg });
    return {
      ok: false as const,
      error: `Unable to verify authenticator code (${name}: ${msg}). Please try again.`,
    };
  }
}

export async function unenrollMfaTotpAction(factorId: string) {
  return executeUnenrollTotp({ factorId }, buildServerMfaDeps());
}
