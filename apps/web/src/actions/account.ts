"use server";

import { requireAuth } from "@/lib/auth/session";
import { prisma, logAuditEvent } from "@oms/database";
import {
  updateAccountProfileSchema,
  changePasswordSchema,
  type UpdateAccountProfileInput,
  type ChangePasswordInput,
} from "@oms/shared";
import { createClient } from "@/lib/supabase/server";

export interface AccountActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  data?: T;
}

/**
 * Update personal profile (Full name, mobile number).
 * Strictly server-authorized using verified session.
 */
export async function updateAccountProfileAction(
  input: UpdateAccountProfileInput
): Promise<AccountActionResult> {
  try {
    const session = await requireAuth();

    const validated = await updateAccountProfileSchema.validate(input, { abortEarly: false });

    const updatedUser = await prisma.user.update({
      where: { id: session.user.id },
      data: {
        fullName: validated.fullName,
        mobileNumber: validated.mobileNumber || null,
      },
    });

    await logAuditEvent({
      actorId: session.user.id,
      workspaceId: session.workspace?.id,
      action: "ACCOUNT_UPDATED",
      resource: "User",
      resourceId: session.user.id,
      metadata: {
        fullName: validated.fullName,
        mobileNumber: validated.mobileNumber,
      },
    });

    return {
      success: true,
      message: "Account profile updated successfully.",
      data: updatedUser,
    };
  } catch (err: unknown) {
    console.error("[Account Update Error]", err);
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
 * Enforces shared password policy and revokes other sessions.
 */
export async function changePasswordAction(
  input: ChangePasswordInput
): Promise<AccountActionResult> {
  try {
    const session = await requireAuth();

    const validated = await changePasswordSchema.validate(input, { abortEarly: false });

    const supabase = await createClient();

    const { error: updateError } = await supabase.auth.updateUser({
      password: validated.newPassword,
    });

    if (updateError) {
      return {
        success: false,
        error: updateError.message || "Failed to update password.",
      };
    }

    // Invalidate existing sessions across other devices
    try {
      await supabase.auth.signOut({ scope: "others" });
    } catch {
      // Ignored
    }

    await logAuditEvent({
      actorId: session.user.id,
      workspaceId: session.workspace?.id,
      action: "PASSWORD_CHANGED",
      resource: "User",
      resourceId: session.user.id,
    });

    return {
      success: true,
      message: "Password changed successfully. All other active sessions have been signed out.",
    };
  } catch (err: unknown) {
    console.error("[Password Change Error]", err);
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
