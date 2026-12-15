import {
  ContextAuthorizationError,
  DomainServiceError,
  type completeAmazonOAuthCallback,
} from "@oms/database";
import type { authenticateSessionTenantContext } from "@oms/database/server-auth";

const ALLOWLISTED_OAUTH_ERROR_CODES = new Set([
  "UNAUTHENTICATED_USER",
  "FORBIDDEN",
  "INVALID_OAUTH_CALLBACK",
  "OAUTH_STATE_INVALID",
  "OAUTH_STATE_EXPIRED",
  "OAUTH_STATE_MISMATCH",
  "OAUTH_STATE_REUSED",
  "OAUTH_ACCOUNT_MISMATCH",
  "AMAZON_LWA_EXCHANGE_FAILED",
  "AMAZON_LWA_MISSING_REFRESH_TOKEN",
  "AMAZON_SP_API_NOT_CONFIGURED",
]);

export function isBrowserNavigationRequest(headers: Headers): boolean {
  const secFetchMode = (headers.get("sec-fetch-mode") ?? "").trim().toLowerCase();
  if (secFetchMode === "navigate") {
    return true;
  }
  const accept = (headers.get("accept") ?? "").toLowerCase();
  return accept.includes("text/html") && !accept.includes("application/json");
}

export function toAllowlistedOAuthErrorCode(rawCode: string | undefined | null): string {
  const normalized = (rawCode ?? "").trim().toUpperCase();
  return ALLOWLISTED_OAUTH_ERROR_CODES.has(normalized) ? normalized : "CALLBACK_FAILED";
}

export interface AmazonCallbackDeps {
  getCookies: () => Promise<Array<{ name: string; value: string }>>;
  authenticateSessionTenantContext: typeof authenticateSessionTenantContext;
  completeAmazonOAuthCallback: typeof completeAmazonOAuthCallback;
}

function withNoReferrer(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleAmazonOAuthCallbackRequest(
  request: Request,
  deps: AmazonCallbackDeps
): Promise<Response> {
  return withNoReferrer(await handleAmazonOAuthCallbackRequestInner(request, deps));
}

async function handleAmazonOAuthCallbackRequestInner(
  request: Request,
  deps: AmazonCallbackDeps
): Promise<Response> {
  const browserRequest = isBrowserNavigationRequest(request.headers);

  const redirectError = (rawCode: string) => {
    const safeCode = toAllowlistedOAuthErrorCode(rawCode);
    return Response.redirect(
      new URL(`/integrations/amazon?oauth_error=${encodeURIComponent(safeCode)}`, request.url),
      302
    );
  };

  try {
    const cookieList = await deps.getCookies();
    const resolved = await deps.authenticateSessionTenantContext({
      cookies: cookieList,
    });

    const url = new URL(request.url);
    const state = url.searchParams.get("state")?.trim() ?? "";
    const spapiOauthCode = url.searchParams.get("spapi_oauth_code")?.trim() ?? "";
    const sellingPartnerId = url.searchParams.get("selling_partner_id")?.trim() ?? "";

    if (!state || !spapiOauthCode || !sellingPartnerId) {
      if (browserRequest) {
        return redirectError("INVALID_OAUTH_CALLBACK");
      }
      return Response.json(
        {
          error: "INVALID_OAUTH_CALLBACK",
          message: "Missing state, spapi_oauth_code, or selling_partner_id.",
        },
        { status: 400 }
      );
    }

    const result = await deps.completeAmazonOAuthCallback(resolved.tenantContext, {
      state,
      spapiOauthCode,
      sellingPartnerId,
    });

    if (browserRequest) {
      return Response.redirect(
        new URL("/integrations/amazon?connected=1", request.url),
        302
      );
    }

    return Response.json({
      connected: true,
      marketplaceAccountId: result.marketplaceAccountId,
      credentialVersion: result.credentialVersion,
    });
  } catch (err) {
    if (err instanceof ContextAuthorizationError) {
      if (browserRequest) {
        return redirectError(err.code);
      }
      return Response.json(
        { error: err.code, message: err.message },
        { status: err.code === "UNAUTHENTICATED_USER" ? 401 : 403 }
      );
    }
    if (err instanceof DomainServiceError) {
      if (browserRequest) {
        return redirectError(err.reason ?? err.code);
      }
      return Response.json(
        { error: err.reason ?? err.code, message: err.message },
        { status: err.statusCode }
      );
    }
    if (browserRequest) {
      return redirectError("CALLBACK_FAILED");
    }
    return Response.json(
      { error: "INTERNAL_SERVER_ERROR", message: "Amazon OAuth callback failed." },
      { status: 500 }
    );
  }
}
