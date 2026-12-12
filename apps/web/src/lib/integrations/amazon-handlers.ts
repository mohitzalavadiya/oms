import {
  type initiateAmazonOAuth,
  type enqueueSyncJob,
  type verifyAmazonConnection,
} from "@oms/database";
import { toSafeActionError, type IntegrationActionResult } from "./handlers";

export interface AmazonIntegrationHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: unknown }>;
  initiateAmazonOAuth: typeof initiateAmazonOAuth;
  enqueueSyncJob: typeof enqueueSyncJob;
  verifyAmazonConnection: typeof verifyAmazonConnection;
  revalidateIntegrationsPaths: (channelSlug?: string) => void;
  env?: Record<string, string | undefined>;
}

export function isAmazonOAuthConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  const clientId = (env.AMAZON_LWA_CLIENT_ID ?? "").trim();
  const clientSecret = (env.AMAZON_LWA_CLIENT_SECRET ?? "").trim();
  const redirectUri = (env.AMAZON_OAUTH_REDIRECT_URI ?? "").trim();
  const appId = (env.AMAZON_SP_API_APP_ID ?? "").trim();
  const stateSecret = (
    env.AMAZON_OAUTH_STATE_SECRET ??
    env.IMPORT_PREVIEW_SECRET ??
    ""
  ).trim();
  return (
    Boolean(clientId) &&
    Boolean(clientSecret) &&
    Boolean(redirectUri) &&
    Boolean(appId) &&
    stateSecret.length >= 32
  );
}

export async function executeInitiateAmazonOAuth(
  input: { marketplaceAccountId?: string | null } | undefined,
  deps: AmazonIntegrationHandlerDeps
): Promise<IntegrationActionResult<{ authorizationUrl: string; expiresAt: number }>> {
  try {
    const session = await deps.requireWorkspace();
    if (!isAmazonOAuthConfigured(deps.env)) {
      return {
        success: false,
        code: "AMAZON_SP_API_NOT_CONFIGURED",
        error:
          "Amazon SP-API / LWA application credentials are not configured. External app registration and approval are required before connecting sellers.",
      };
    }

    const res = await deps.initiateAmazonOAuth(session.tenantContext as never, {
      marketplaceAccountId: input?.marketplaceAccountId ?? null,
    });
    return {
      success: true,
      data: {
        authorizationUrl: res.authorizationUrl,
        expiresAt: res.expiresAt,
      },
    };
  } catch (err) {
    return toSafeActionError(err, "Failed to initiate Amazon OAuth authorization.");
  }
}

export async function executeEnqueueAmazonOrderSync(
  input: { marketplaceAccountId: string },
  deps: AmazonIntegrationHandlerDeps
): Promise<
  IntegrationActionResult<{
    jobId: string;
    status: string;
    enqueued: boolean;
    coalesced: boolean;
  }>
> {
  try {
    const session = await deps.requireWorkspace();
    const marketplaceAccountId =
      typeof input?.marketplaceAccountId === "string"
        ? input.marketplaceAccountId.trim()
        : "";
    if (!marketplaceAccountId) {
      return {
        success: false,
        code: "VALIDATION_ERROR",
        error: "Marketplace account ID is required.",
      };
    }

    const env = deps.env ?? process.env;
    if (!(env.AMAZON_LWA_CLIENT_ID ?? "").trim() || !(env.AMAZON_LWA_CLIENT_SECRET ?? "").trim()) {
      return {
        success: false,
        code: "AMAZON_SP_API_NOT_CONFIGURED",
        error:
          "Amazon LWA client credentials are not configured. Orders synchronization cannot run until external Amazon prerequisites are configured.",
      };
    }

    const result = await deps.enqueueSyncJob(session.tenantContext, {
      marketplaceAccountId,
      jobType: "ORDER_SYNC",
    });
    deps.revalidateIntegrationsPaths("amazon");

    return {
      success: true,
      message: result.coalesced
        ? "An Amazon order sync job is already queued or running."
        : "Amazon order sync job queued for worker execution.",
      data: {
        jobId: result.job.id,
        status: result.job.status,
        enqueued: result.enqueued,
        coalesced: result.coalesced,
      },
    };
  } catch (err) {
    return toSafeActionError(err, "Failed to enqueue Amazon order sync.");
  }
}

export async function executeVerifyAmazonConnection(
  input: { marketplaceAccountId: string },
  deps: AmazonIntegrationHandlerDeps
): Promise<IntegrationActionResult<{ connected: boolean; marketplaceIds: string[] }>> {
  try {
    const session = await deps.requireWorkspace();
    const marketplaceAccountId =
      typeof input?.marketplaceAccountId === "string"
        ? input.marketplaceAccountId.trim()
        : "";
    if (!marketplaceAccountId) {
      return {
        success: false,
        code: "VALIDATION_ERROR",
        error: "Marketplace account ID is required.",
      };
    }

    const res = await deps.verifyAmazonConnection(session.tenantContext as never, {
      marketplaceAccountId,
    });
    deps.revalidateIntegrationsPaths("amazon");
    return {
      success: true,
      message: "Amazon SP-API connection verified.",
      data: res,
    };
  } catch (err) {
    return toSafeActionError(err, "Failed to verify Amazon SP-API connection.");
  }
}
