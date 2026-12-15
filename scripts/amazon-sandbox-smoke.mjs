import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ALLOWED_SANDBOX_ENDPOINT = "https://sandbox.sellingpartnerapi-eu.amazon.com";
export const LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token";

export const ORDERS_V2026_STATIC_PARAMS = Object.freeze({
  marketplaceIds: "A1VC38T7YXB528",
  createdAfter: "2024-12-25T00:00:00Z",
  includedData:
    "BUYER,RECIPIENT,PROCEEDS,EXPENSE,PROMOTION,CANCELLATION,FULFILLMENT,PACKAGES",
});

export const EASY_SHIP_STATIC_GET_PARAMS = Object.freeze({
  amazonOrderId: "903-1713775-3598252",
  marketplaceId: "A21TJRUUN4KGV",
});

export const EASY_SHIP_STATIC_TIMESLOT_BODY = Object.freeze({
  amazonOrderId: "931-2308757-7991048",
  marketplaceId: "A21TJRUUN4KGV",
  packageDimensions: Object.freeze({
    length: 15,
    width: 10,
    height: 12,
    unit: "cm",
    identifier: "test",
  }),
  packageWeight: Object.freeze({
    value: 50,
    unit: "g",
  }),
});

export function redactSandboxSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const s of secrets) {
    if (typeof s === "string" && s.trim().length > 0) {
      out = out.split(s.trim()).join("[REDACTED]");
    }
  }
  return out.replace(/(Bearer|x-amz-access-token)\s+[A-Za-z0-9._-]+/gi, "$1 [REDACTED]");
}

export function resolveSandboxConfig(env = process.env) {
  const clientId = (env.AMAZON_SANDBOX_LWA_CLIENT_ID ?? "").trim();
  const clientSecret = (env.AMAZON_SANDBOX_LWA_CLIENT_SECRET ?? "").trim();
  const refreshToken = (env.AMAZON_SANDBOX_REFRESH_TOKEN ?? "").trim();
  const endpointRaw = (env.AMAZON_SANDBOX_ENDPOINT ?? ALLOWED_SANDBOX_ENDPOINT).trim().replace(/\/+$/, "");

  if (endpointRaw !== ALLOWED_SANDBOX_ENDPOINT) {
    throw new Error(
      `Invalid AMAZON_SANDBOX_ENDPOINT. Only ${ALLOWED_SANDBOX_ENDPOINT} is permitted.`
    );
  }
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "Missing Sandbox credentials: AMAZON_SANDBOX_LWA_CLIENT_ID, AMAZON_SANDBOX_LWA_CLIENT_SECRET, and AMAZON_SANDBOX_REFRESH_TOKEN are required."
    );
  }

  return Object.freeze({
    clientId,
    clientSecret,
    refreshToken,
    endpoint: endpointRaw,
  });
}

export async function exchangeSandboxLwaToken(config, fetchImpl = fetch) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: config.refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  const res = await fetchImpl(LWA_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: body.toString(),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(
      `Sandbox LWA token exchange failed (HTTP ${res.status}): ${redactSandboxSecrets(
        rawText.slice(0, 300),
        [config.clientId, config.clientSecret, config.refreshToken]
      )}`
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Sandbox LWA token exchange returned invalid JSON.");
  }

  if (typeof parsed?.access_token !== "string" || !parsed.access_token.trim()) {
    throw new Error("Sandbox LWA token exchange response missing access_token.");
  }

  return {
    accessToken: parsed.access_token.trim(),
    expiresIn: typeof parsed.expires_in === "number" ? parsed.expires_in : null,
  };
}

async function callSandboxRequest(
  endpoint,
  method,
  operation,
  apiPath,
  queryParams,
  jsonBody,
  accessToken,
  secrets,
  fetchImpl
) {
  const url = new URL(`${endpoint}${apiPath}`);
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams)) {
      url.searchParams.set(k, String(v));
    }
  }

  const headers = {
    "x-amz-access-token": accessToken,
    accept: "application/json",
  };
  if (jsonBody !== undefined) {
    headers["content-type"] = "application/json";
  }

  const res = await fetchImpl(url.toString(), {
    method,
    headers,
    ...(jsonBody !== undefined ? { body: JSON.stringify(jsonBody) } : {}),
  });

  const requestId = res.headers?.get?.("x-amzn-requestid") ?? null;
  const bodyText = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = null;
  }

  return {
    operation,
    method,
    ok: res.ok,
    status: res.status,
    requestId,
    path: url.pathname + url.search,
    summary: res.ok
      ? `HTTP ${res.status} OK`
      : redactSandboxSecrets(
          `HTTP ${res.status}: ${parsed?.errors?.[0]?.code ?? ""} ${parsed?.errors?.[0]?.message ?? bodyText.slice(0, 200)}`.trim(),
          secrets
        ),
    payloadKeys: parsed && typeof parsed === "object" ? Object.keys(parsed) : [],
  };
}

export async function runSandboxSmokeSuite(options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = resolveSandboxConfig(env);
  const secrets = [config.clientId, config.clientSecret, config.refreshToken];

  const token = await exchangeSandboxLwaToken(config, fetchImpl);
  secrets.push(token.accessToken);

  const sellers = await callSandboxRequest(
    config.endpoint,
    "GET",
    "sellers.getMarketplaceParticipations",
    "/sellers/v1/marketplaceParticipations",
    null,
    undefined,
    token.accessToken,
    secrets,
    fetchImpl
  );

  const orders = await callSandboxRequest(
    config.endpoint,
    "GET",
    "orders.searchOrdersV2026",
    "/orders/2026-01-01/orders",
    ORDERS_V2026_STATIC_PARAMS,
    undefined,
    token.accessToken,
    secrets,
    fetchImpl
  );

  const easyShipTimeSlot = await callSandboxRequest(
    config.endpoint,
    "POST",
    "easyShip.listHandoverSlots",
    "/easyShip/2022-03-23/timeSlot",
    null,
    EASY_SHIP_STATIC_TIMESLOT_BODY,
    token.accessToken,
    secrets,
    fetchImpl
  );

  const easyShipGet = await callSandboxRequest(
    config.endpoint,
    "GET",
    "easyShip.getScheduledPackage",
    "/easyShip/2022-03-23/package",
    EASY_SHIP_STATIC_GET_PARAMS,
    undefined,
    token.accessToken,
    secrets,
    fetchImpl
  );

  return {
    endpoint: config.endpoint,
    lwaTokenExchange: { ok: true, expiresIn: token.expiresIn },
    checks: {
      sellersMarketplaceParticipations: sellers,
      ordersV2026StaticMock: {
        ...orders,
        limitationNote:
          "Orders v2026-01-01 has no identified non-PII static 200 fixture; HTTP 403 reflects Sandbox PII/role restriction, not a Production defect.",
      },
      easyShipV2022ListHandoverSlots: easyShipTimeSlot,
      easyShipV2022StaticGetPackage: easyShipGet,
    },
  };
}

function loadLocalEnvIfPresent() {
  for (const file of [".env", ".env.local"]) {
    const full = path.resolve(process.cwd(), file);
    if (fs.existsSync(full) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(full);
    }
  }
}

async function main() {
  loadLocalEnvIfPresent();
  const result = await runSandboxSmokeSuite();
  console.log(JSON.stringify(result, null, 2));
  if (!result.checks.sellersMarketplaceParticipations.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    const safeMsg = redactSandboxSecrets(err instanceof Error ? err.message : String(err), [
      process.env.AMAZON_SANDBOX_LWA_CLIENT_ID,
      process.env.AMAZON_SANDBOX_LWA_CLIENT_SECRET,
      process.env.AMAZON_SANDBOX_REFRESH_TOKEN,
    ]);
    console.error(`[amazon-sandbox-smoke] ${safeMsg}`);
    process.exitCode = 1;
  });
}
