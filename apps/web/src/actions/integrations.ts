"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  connectOrReconnectMarketplaceAccount,
  disconnectMarketplaceAccount,
  enqueueSyncJob,
  initiateAmazonOAuth,
  setMarketplaceAccountSyncEnabled,
  verifyAmazonConnection,
  type DisconnectMarketplaceAccountResult,
  type SetMarketplaceAccountSyncEnabledResult,
} from "@oms/database";
import type {
  ConnectOrReconnectMarketplaceAccountInput,
  DisconnectMarketplaceAccountInput,
  SetMarketplaceAccountSyncEnabledInput,
} from "@oms/shared";
import {
  executeConnectMarketplace,
  executeDisconnectMarketplace,
  executeReconnectMarketplace,
  executeToggleMarketplaceSync,
  type IntegrationActionResult,
  type IntegrationHandlerDeps,
} from "@/lib/integrations/handlers";
import {
  executeEnqueueAmazonOrderSync,
  executeInitiateAmazonOAuth,
  executeVerifyAmazonConnection,
  type AmazonIntegrationHandlerDeps,
} from "@/lib/integrations/amazon-handlers";

export type { IntegrationActionResult };

function revalidateIntegrationsPaths(channelSlug?: string): void {
  revalidatePath("/integrations");
  revalidatePath("/integrations/sync-history");
  if (channelSlug) {
    revalidatePath(`/integrations/${channelSlug}`);
  } else {
    revalidatePath("/integrations/[channel]", "page");
  }
}

const SERVER_DEPS: IntegrationHandlerDeps = {
  requireWorkspace,
  connectOrReconnectMarketplaceAccount,
  disconnectMarketplaceAccount,
  setMarketplaceAccountSyncEnabled,
  revalidateIntegrationsPaths,
};

/**
 * Fail-closed server action for connecting a marketplace account (`D11`).
 * Derives tenant context strictly from `requireWorkspace()`.
 */
export async function connectMarketplaceAction(
  input: ConnectOrReconnectMarketplaceAccountInput
): Promise<IntegrationActionResult<never>> {
  return executeConnectMarketplace(input, SERVER_DEPS);
}

/**
 * Fail-closed server action for reconnecting / rotating credentials for a marketplace account (`D11`).
 * Derives tenant context strictly from `requireWorkspace()`.
 */
export async function reconnectMarketplaceAction(
  input: ConnectOrReconnectMarketplaceAccountInput
): Promise<IntegrationActionResult<never>> {
  return executeReconnectMarketplace(input, SERVER_DEPS);
}

/**
 * Safely disconnects a workspace-scoped marketplace account, revoking active credentials
 * and cancelling queued sync jobs.
 */
export async function disconnectMarketplaceAction(
  input: DisconnectMarketplaceAccountInput
): Promise<IntegrationActionResult<DisconnectMarketplaceAccountResult>> {
  return executeDisconnectMarketplace(input, SERVER_DEPS);
}

/**
 * Toggles `syncEnabled` on an active `CONNECTED` workspace marketplace account.
 */
const AMAZON_SERVER_DEPS: AmazonIntegrationHandlerDeps = {
  requireWorkspace,
  initiateAmazonOAuth,
  enqueueSyncJob,
  verifyAmazonConnection,
  revalidateIntegrationsPaths,
};

export async function toggleMarketplaceSyncAction(
  input: SetMarketplaceAccountSyncEnabledInput
): Promise<IntegrationActionResult<SetMarketplaceAccountSyncEnabledResult>> {
  return executeToggleMarketplaceSync(input, SERVER_DEPS);
}

export async function initiateAmazonOAuthAction(input?: {
  marketplaceAccountId?: string | null;
}) {
  return executeInitiateAmazonOAuth(input, AMAZON_SERVER_DEPS);
}

export async function enqueueAmazonOrderSyncAction(input: {
  marketplaceAccountId: string;
}) {
  return executeEnqueueAmazonOrderSync(input, AMAZON_SERVER_DEPS);
}

export async function verifyAmazonConnectionAction(input: {
  marketplaceAccountId: string;
}) {
  return executeVerifyAmazonConnection(input, AMAZON_SERVER_DEPS);
}
