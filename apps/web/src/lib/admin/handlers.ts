import {
  ContextAuthorizationError,
  DomainServiceError,
  type AdminSetBusinessOwnerStatusResult,
  type PlatformAdminContext,
  type cancelSyncJobAdmin,
  type governMarketplaceAccountAdmin,
  type requeueSyncJobAdmin,
  type setBusinessOwnerStatusAdmin,
} from "@oms/database";
import {
  adminCancelSyncJobSchema,
  adminGovernMarketplaceAccountSchema,
  adminRequeueSyncJobSchema,
  adminSetBusinessOwnerStatusSchema,
  type AdminCancelSyncJobInput,
  type AdminGovernMarketplaceAccountInput,
  type AdminRequeueSyncJobInput,
  type AdminSetBusinessOwnerStatusInput,
} from "@oms/shared";
import {
  serializeAdminMarketplaceAccount,
  serializeAdminSyncJob,
  type SerializedAdminRedactedMarketplaceAccountSummary,
  type SerializedAdminRedactedSyncJobSummary,
} from "./serializers";

export interface AdminActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface AdminHandlerDeps {
  requirePlatformAdmin: () => Promise<{ platformAdminContext: PlatformAdminContext }>;
  setBusinessOwnerStatusAdmin: typeof setBusinessOwnerStatusAdmin;
  governMarketplaceAccountAdmin: typeof governMarketplaceAccountAdmin;
  cancelSyncJobAdmin: typeof cancelSyncJobAdmin;
  requeueSyncJobAdmin: typeof requeueSyncJobAdmin;
  revalidateAdminPaths: (workspaceId?: string) => void;
}

export function toAdminActionError(
  err: unknown,
  fallbackMessage: string
): AdminActionResult<never> {
  if (err instanceof ContextAuthorizationError) {
    return {
      success: false,
      error: err.message,
      code: err.code,
    };
  }
  if (err instanceof DomainServiceError) {
    return {
      success: false,
      error: err.message,
      code: err.reason ?? err.code,
    };
  }
  if (
    err &&
    typeof err === "object" &&
    "errors" in err &&
    Array.isArray((err as { errors: unknown[] }).errors) &&
    typeof (err as { errors: unknown[] }).errors[0] === "string"
  ) {
    return {
      success: false,
      error: (err as { errors: string[] }).errors[0],
      code: "VALIDATION_ERROR",
    };
  }
  return {
    success: false,
    error: fallbackMessage,
    code: "INTERNAL_ERROR",
  };
}

export async function executeSetBusinessOwnerStatus(
  input: AdminSetBusinessOwnerStatusInput,
  deps: AdminHandlerDeps
): Promise<AdminActionResult<AdminSetBusinessOwnerStatusResult>> {
  try {
    const session = await deps.requirePlatformAdmin();
    const dto = (await adminSetBusinessOwnerStatusSchema
      .noUnknown(true, "Unexpected fields in business owner governance request")
      .validate(input, {
        abortEarly: false,
        stripUnknown: false,
      })) as AdminSetBusinessOwnerStatusInput;

    const result = await deps.setBusinessOwnerStatusAdmin(
      session.platformAdminContext,
      dto
    );
    deps.revalidateAdminPaths(result.workspaceId ?? undefined);

    return {
      success: true,
      message: `Business owner status updated to ${result.nextUserStatus}.`,
      data: result,
    };
  } catch (err) {
    return toAdminActionError(err, "Failed to update business owner status");
  }
}

export async function executeGovernMarketplaceAccount(
  input: AdminGovernMarketplaceAccountInput,
  deps: AdminHandlerDeps
): Promise<AdminActionResult<SerializedAdminRedactedMarketplaceAccountSummary>> {
  try {
    const session = await deps.requirePlatformAdmin();
    const dto = (await adminGovernMarketplaceAccountSchema
      .noUnknown(true, "Unexpected fields in marketplace governance request")
      .validate(input, {
        abortEarly: false,
        stripUnknown: false,
      })) as AdminGovernMarketplaceAccountInput;

    if (
      dto.nextAccountStatus === undefined &&
      dto.isActive === undefined &&
      dto.syncEnabled === undefined
    ) {
      return {
        success: false,
        error:
          "At least one governance field (status, active state, or sync flag) must be specified.",
        code: "VALIDATION_ERROR",
      };
    }

    const updated = await deps.governMarketplaceAccountAdmin(
      session.platformAdminContext,
      dto
    );
    deps.revalidateAdminPaths(updated.workspaceId);

    return {
      success: true,
      message: `Marketplace account "${updated.displayName}" governance updated.`,
      data: serializeAdminMarketplaceAccount(updated),
    };
  } catch (err) {
    return toAdminActionError(err, "Failed to update marketplace account governance");
  }
}

export async function executeCancelSyncJob(
  input: AdminCancelSyncJobInput,
  deps: AdminHandlerDeps
): Promise<AdminActionResult<SerializedAdminRedactedSyncJobSummary>> {
  try {
    const session = await deps.requirePlatformAdmin();
    const dto = (await adminCancelSyncJobSchema
      .noUnknown(true, "Unexpected fields in sync job cancellation request")
      .validate(input, {
        abortEarly: false,
        stripUnknown: false,
      })) as AdminCancelSyncJobInput;

    const cancelled = await deps.cancelSyncJobAdmin(session.platformAdminContext, dto);
    deps.revalidateAdminPaths(cancelled.workspaceId);

    return {
      success: true,
      message: `Sync job ${cancelled.id} cancelled.`,
      data: serializeAdminSyncJob(cancelled),
    };
  } catch (err) {
    return toAdminActionError(err, "Failed to cancel sync job");
  }
}

export async function executeRequeueSyncJob(
  input: AdminRequeueSyncJobInput,
  deps: AdminHandlerDeps
): Promise<AdminActionResult<SerializedAdminRedactedSyncJobSummary>> {
  try {
    const session = await deps.requirePlatformAdmin();
    const dto = (await adminRequeueSyncJobSchema
      .noUnknown(true, "Unexpected fields in sync job requeue request")
      .validate(input, {
        abortEarly: false,
        stripUnknown: false,
      })) as AdminRequeueSyncJobInput;

    const requeued = await deps.requeueSyncJobAdmin(session.platformAdminContext, dto);
    deps.revalidateAdminPaths(requeued.workspaceId);

    return {
      success: true,
      message: `Sync job ${requeued.id} requeued.`,
      data: serializeAdminSyncJob(requeued),
    };
  } catch (err) {
    return toAdminActionError(err, "Failed to requeue sync job");
  }
}
