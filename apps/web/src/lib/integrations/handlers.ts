import {
  DomainServiceError,
  type connectOrReconnectMarketplaceAccount,
  type disconnectMarketplaceAccount,
  type DisconnectMarketplaceAccountResult,
  type setMarketplaceAccountSyncEnabled,
  type SetMarketplaceAccountSyncEnabledResult,
} from "@oms/database";
import {
  connectMarketplaceAccountSchema,
  disconnectMarketplaceAccountSchema,
  setMarketplaceSyncEnabledSchema,
  type ConnectOrReconnectMarketplaceAccountInput,
  type DisconnectMarketplaceAccountInput,
  type SetMarketplaceAccountSyncEnabledInput,
} from "@oms/shared";

export interface IntegrationActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface IntegrationHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: unknown }>;
  connectOrReconnectMarketplaceAccount: typeof connectOrReconnectMarketplaceAccount;
  disconnectMarketplaceAccount: typeof disconnectMarketplaceAccount;
  setMarketplaceAccountSyncEnabled: typeof setMarketplaceAccountSyncEnabled;
  revalidateIntegrationsPaths: (channelSlug?: string) => void;
}

export function toSafeActionError(
  err: unknown,
  fallbackMessage: string
): IntegrationActionResult<never> {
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

export async function executeConnectMarketplace(
  input: ConnectOrReconnectMarketplaceAccountInput,
  deps: IntegrationHandlerDeps
): Promise<IntegrationActionResult<never>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await connectMarketplaceAccountSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as ConnectOrReconnectMarketplaceAccountInput;

    await deps.connectOrReconnectMarketplaceAccount(session.tenantContext, dto);
    return {
      success: false,
      error: "Marketplace connection is currently unavailable.",
      code: "PROVIDER_UNAVAILABLE",
    };
  } catch (err: unknown) {
    return toSafeActionError(
      err,
      "Marketplace connection is disabled pending official authentication verification."
    );
  }
}

export async function executeReconnectMarketplace(
  input: ConnectOrReconnectMarketplaceAccountInput,
  deps: IntegrationHandlerDeps
): Promise<IntegrationActionResult<never>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await connectMarketplaceAccountSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as ConnectOrReconnectMarketplaceAccountInput;

    await deps.connectOrReconnectMarketplaceAccount(session.tenantContext, dto);
    return {
      success: false,
      error: "Marketplace reconnection is currently unavailable.",
      code: "PROVIDER_UNAVAILABLE",
    };
  } catch (err: unknown) {
    return toSafeActionError(
      err,
      "Marketplace reconnection is disabled pending official authentication verification."
    );
  }
}

export async function executeDisconnectMarketplace(
  input: DisconnectMarketplaceAccountInput,
  deps: IntegrationHandlerDeps
): Promise<IntegrationActionResult<DisconnectMarketplaceAccountResult>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await disconnectMarketplaceAccountSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as DisconnectMarketplaceAccountInput;

    const result = await deps.disconnectMarketplaceAccount(session.tenantContext, dto);
    deps.revalidateIntegrationsPaths(result.account.channel.toLowerCase());

    return {
      success: true,
      message: result.alreadyDisconnected
        ? "Marketplace account is already disconnected."
        : "Marketplace account disconnected and active credentials revoked.",
      data: result,
    };
  } catch (err: unknown) {
    return toSafeActionError(err, "Failed to disconnect marketplace account.");
  }
}

export async function executeToggleMarketplaceSync(
  input: SetMarketplaceAccountSyncEnabledInput,
  deps: IntegrationHandlerDeps
): Promise<IntegrationActionResult<SetMarketplaceAccountSyncEnabledResult>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await setMarketplaceSyncEnabledSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as SetMarketplaceAccountSyncEnabledInput;

    const result = await deps.setMarketplaceAccountSyncEnabled(session.tenantContext, dto);
    deps.revalidateIntegrationsPaths(result.account.channel.toLowerCase());

    return {
      success: true,
      message: result.changed
        ? `Marketplace synchronization ${result.account.syncEnabled ? "enabled" : "paused"}.`
        : "Marketplace synchronization state unchanged.",
      data: result,
    };
  } catch (err: unknown) {
    return toSafeActionError(err, "Failed to update marketplace synchronization setting.");
  }
}
