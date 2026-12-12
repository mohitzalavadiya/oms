"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import { requireAuth } from "@/lib/auth/session";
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
} from "@/lib/auth/inactivity";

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
    const session = await requireAuth();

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
    const session = await requireAuth();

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
