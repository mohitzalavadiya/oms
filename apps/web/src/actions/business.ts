"use server";

import { requireWorkspace } from "@/lib/auth/session";
import { prisma, logAuditEvent } from "@oms/database";
import {
  updateBusinessProfileSchema,
  type UpdateBusinessProfileInput,
} from "@oms/shared";

export interface BusinessActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  data?: T;
}

/**
 * Update Business Profile.
 * Strictly checks that the active user owns the workspace.
 * Cross-tenant updates are impossible because workspace ID is derived strictly from server session.
 */
export async function updateBusinessProfileAction(
  input: UpdateBusinessProfileInput
): Promise<BusinessActionResult> {
  try {
    const session = await requireWorkspace();

    const validated = await updateBusinessProfileSchema.validate(input, { abortEarly: false });

    // Enforce 1:1 ownership
    if (session.workspace.ownerId !== session.user.id) {
      return {
        success: false,
        error: "Unauthorized: You do not have ownership privileges for this workspace.",
      };
    }

    const updatedWorkspace = await prisma.workspace.update({
      where: { id: session.workspace.id },
      data: {
        name: validated.name,
        legalName: validated.legalName || null,
        email: validated.email || null,
        phone: validated.phone || null,
        address: validated.address || null,
        city: validated.city || null,
        pincode: validated.pincode || null,
        state: validated.state || null,
        gstin: validated.gstin || null,
        timezone: validated.timezone || "Asia/Kolkata",
        currency: validated.currency || "INR",
        dateFormat: validated.dateFormat || "DD/MM/YYYY",
      },
    });

    await logAuditEvent({
      workspaceId: session.workspace.id,
      actorId: session.user.id,
      action: "BUSINESS_PROFILE_UPDATED",
      resource: "Workspace",
      resourceId: session.workspace.id,
      metadata: {
        name: validated.name,
        legalName: validated.legalName,
        gstin: validated.gstin,
      },
    });

    return {
      success: true,
      message: "Business profile updated successfully.",
      data: updatedWorkspace,
    };
  } catch (err: unknown) {
    console.error("[Business Update Error]", err);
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
