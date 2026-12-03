"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import { prisma, appendTransactionalAuditEvent } from "@oms/database";
import {
  AUDIT_ACTIONS,
  extractPartialBusinessProfileUpdate,
  type PartialUpdateBusinessProfileInput,
} from "@oms/shared";

export interface BusinessActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  data?: T;
}

/**
 * Update Business Profile.
 * Strictly checks that the active user owns the workspace, rejects unknown keys,
 * preserves omitted fields untouched, and records a transactional audit event.
 */
export async function updateBusinessProfileAction(
  input: PartialUpdateBusinessProfileInput
): Promise<BusinessActionResult> {
  try {
    const session = await requireWorkspace();

    const updateData = await extractPartialBusinessProfileUpdate(input);

    // Enforce 1:1 ownership
    if (session.workspace.ownerId !== session.user.id) {
      return {
        success: false,
        error: "Unauthorized: You do not have ownership privileges for this workspace.",
      };
    }

    const updatedWorkspace = await prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.update({
        where: { id: session.workspace.id },
        data: updateData,
      });

      await appendTransactionalAuditEvent(tx, {
        context: session.tenantContext,
        action: AUDIT_ACTIONS.BUSINESS_PROFILE_UPDATED,
        resource: "Workspace",
        resourceId: session.workspace.id,
        metadata: {
          updatedFields: Object.keys(updateData),
          name: updateData.name ?? session.workspace.name,
          gstin:
            Object.prototype.hasOwnProperty.call(updateData, "gstin")
              ? updateData.gstin
              : session.workspace.gstin,
        },
      });

      return workspace;
    });

    revalidatePath("/settings/business");
    revalidatePath("/");

    return {
      success: true,
      message: "Business profile updated successfully.",
      data: updatedWorkspace,
    };
  } catch (err: unknown) {
    console.error("[Business Update Error]", err instanceof Error ? err.message : "Validation error");
    if (err && typeof err === "object" && "errors" in err && Array.isArray((err as { errors: unknown[] }).errors)) {
      return {
        success: false,
        error: (err as { errors: string[] }).errors[0],
      };
    }
    return {
      success: false,
      error: "Failed to update business profile.",
    };
  }
}
