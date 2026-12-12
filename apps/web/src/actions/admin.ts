"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/auth/session";
import {
  cancelSyncJobAdmin,
  governMarketplaceAccountAdmin,
  requeueSyncJobAdmin,
  setBusinessOwnerStatusAdmin,
  type AdminSetBusinessOwnerStatusResult,
} from "@oms/database";
import type {
  AdminCancelSyncJobInput,
  AdminGovernMarketplaceAccountInput,
  AdminRequeueSyncJobInput,
  AdminSetBusinessOwnerStatusInput,
} from "@oms/shared";
import {
  executeCancelSyncJob,
  executeGovernMarketplaceAccount,
  executeRequeueSyncJob,
  executeSetBusinessOwnerStatus,
  type AdminActionResult,
  type AdminHandlerDeps,
} from "@/lib/admin/handlers";
import type {
  SerializedAdminRedactedMarketplaceAccountSummary,
  SerializedAdminRedactedSyncJobSummary,
} from "@/lib/admin/serializers";

export type { AdminActionResult };

function revalidateAdminPaths(workspaceId?: string): void {
  revalidatePath("/admin");
  revalidatePath("/admin/businesses");
  revalidatePath("/admin/marketplaces");
  revalidatePath("/admin/jobs");
  revalidatePath("/admin/audit-logs");
  if (workspaceId) {
    revalidatePath(`/admin/businesses/${workspaceId}`);
  }
}

const SERVER_DEPS: AdminHandlerDeps = {
  requirePlatformAdmin,
  setBusinessOwnerStatusAdmin,
  governMarketplaceAccountAdmin,
  cancelSyncJobAdmin,
  requeueSyncJobAdmin,
  revalidateAdminPaths,
};

export async function setBusinessOwnerStatusAdminAction(
  input: AdminSetBusinessOwnerStatusInput
): Promise<AdminActionResult<AdminSetBusinessOwnerStatusResult>> {
  return executeSetBusinessOwnerStatus(input, SERVER_DEPS);
}

export async function governMarketplaceAccountAdminAction(
  input: AdminGovernMarketplaceAccountInput
): Promise<AdminActionResult<SerializedAdminRedactedMarketplaceAccountSummary>> {
  return executeGovernMarketplaceAccount(input, SERVER_DEPS);
}

export async function cancelSyncJobAdminAction(
  input: AdminCancelSyncJobInput
): Promise<AdminActionResult<SerializedAdminRedactedSyncJobSummary>> {
  return executeCancelSyncJob(input, SERVER_DEPS);
}

export async function requeueSyncJobAdminAction(
  input: AdminRequeueSyncJobInput
): Promise<AdminActionResult<SerializedAdminRedactedSyncJobSummary>> {
  return executeRequeueSyncJob(input, SERVER_DEPS);
}
