import { createHmac } from "node:crypto";
import { prisma } from "@oms/database";
import {
  authenticateSessionTenantContext,
  authenticateSessionPlatformAdminContext,
} from "@oms/database/server-auth";

export const TEST_INACTIVITY_SECRET =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export function createActiveBusinessOwner(overrides = {}) {
  const userId = overrides.userId ?? "usr_owner_1";
  return {
    id: userId,
    authUserId: overrides.authUserId ?? "auth_owner_1",
    fullName: "Owner One",
    email: overrides.email ?? "owner1@example.com",
    mobileNumber: "9876543210",
    role: overrides.role ?? "BUSINESS_OWNER",
    status: overrides.status ?? "ACTIVE",
    passwordChangedAt:
      overrides.passwordChangedAt === undefined ? new Date() : overrides.passwordChangedAt,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    workspace:
      overrides.workspace === null
        ? null
        : {
            id: overrides.workspaceId ?? "ws_1",
            name: "Merchant Hub",
            ownerId: overrides.workspaceOwnerId ?? userId,
            currency: "INR",
            timezone: "Asia/Kolkata",
            dateFormat: "DD/MM/YYYY",
            createdAt: new Date("2026-12-01T00:00:00Z"),
            updatedAt: new Date("2026-12-01T00:00:00Z"),
          },
  };
}

export function createActivePlatformAdmin(overrides = {}) {
  return {
    id: overrides.userId ?? "usr_admin_1",
    authUserId: overrides.authUserId ?? "auth_admin_1",
    fullName: "Admin One",
    email: overrides.email ?? "admin@example.com",
    mobileNumber: null,
    role: overrides.role ?? "PLATFORM_ADMIN",
    status: overrides.status ?? "ACTIVE",
    passwordChangedAt:
      overrides.passwordChangedAt === undefined ? new Date() : overrides.passwordChangedAt,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    workspace: overrides.workspace ?? null,
  };
}

export function signInactivityCookieValue(
  authUserId,
  timestampMs = Date.now(),
  secret = TEST_INACTIVITY_SECRET
) {
  const timestampStr = String(timestampMs);
  const signature = createHmac("sha256", secret)
    .update(`${timestampStr}:${authUserId}`)
    .digest("hex");
  return `${timestampStr}.${authUserId}.${signature}`;
}

export function createSupabaseSessionCookies(
  authUserId,
  email,
  options = {}
) {
  const jwtHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString(
    "base64url"
  );
  const jwtPayload = Buffer.from(
    JSON.stringify({
      sub: authUserId,
      email,
      aal: options.aal ?? "aal2",
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
    "utf8"
  ).toString("base64url");
  const jwtSig = Buffer.from("signature", "utf8").toString("base64url");
  const sessionPayload = {
    access_token: `${jwtHeader}.${jwtPayload}.${jwtSig}`,
    refresh_token: "refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: authUserId,
      email,
    },
  };
  const cookies = [
    {
      name: "sb-mockproject-auth-token",
      value: `base64-${Buffer.from(JSON.stringify(sessionPayload), "utf8").toString("base64url")}`,
    },
  ];
  if (options.omitInactivityCookie !== true) {
    cookies.push({
      name: "oms_last_active",
      value:
        options.inactivityCookieOverride ??
        signInactivityCookieValue(
          authUserId,
          options.inactivityTimestampMs ?? Date.now(),
          options.inactivitySecret ?? TEST_INACTIVITY_SECRET
        ),
    });
  }
  return cookies;
}

export async function withServerAuthEnv(fn, overrides = {}) {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevServerUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const prevSecret = process.env.SESSION_INACTIVITY_SECRET;

  process.env.NEXT_PUBLIC_SUPABASE_URL =
    overrides.supabaseUrl ?? "https://mockproject.supabase.co";
  process.env.SUPABASE_URL = overrides.supabaseUrl ?? "https://mockproject.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = overrides.anonKey ?? "mock-anon-key";
  if (overrides.inactivitySecret === null) {
    delete process.env.SESSION_INACTIVITY_SECRET;
  } else {
    process.env.SESSION_INACTIVITY_SECRET =
      overrides.inactivitySecret ?? TEST_INACTIVITY_SECRET;
  }

  try {
    return await fn();
  } finally {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevServerUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevServerUrl;
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.SESSION_INACTIVITY_SECRET;
    else process.env.SESSION_INACTIVITY_SECRET = prevSecret;
  }
}

/**
 * Test-only offline auth harness simulating Supabase `/auth/v1/user` HTTP responses
 * and `prisma.user.findUnique` lookups outside all production package sources/builds.
 */
export async function withMockedAuthRuntime(t, config, fn) {
  return withServerAuthEnv(async () => {
    const usersByAuthId = new Map();
    for (const user of config.users ?? []) {
      usersByAuthId.set(user.authUserId, user);
    }

    let authResponse = config.authResponse ?? {
      id: "auth_owner_1",
      email: "owner1@example.com",
      last_sign_in_at: new Date().toISOString(),
    };
    let authStatus = config.authStatus ?? 200;
    let fetchCalls = 0;
    let dbLookupCalls = 0;

    t.mock.method(globalThis, "fetch", async (url) => {
      if (String(url).includes("/factors")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      fetchCalls += 1;
      return new Response(JSON.stringify(authResponse), {
        status: authStatus,
        headers: { "content-type": "application/json" },
      });
    });

    const originalFindUnique = prisma.user.findUnique;
    prisma.user.findUnique = async ({ where }) => {
      dbLookupCalls += 1;
      return usersByAuthId.get(where.authUserId) ?? null;
    };

    try {
      return await fn({
        setAuthResponse(nextResponse, nextStatus = 200) {
          authResponse = nextResponse;
          authStatus = nextStatus;
        },
        getFetchCallCount: () => fetchCalls,
        getDbLookupCallCount: () => dbLookupCalls,
      });
    } finally {
      prisma.user.findUnique = originalFindUnique;
    }
  }, config.envOverrides);
}

export async function mintTenantContextViaServerAuth(t, ownerOverrides = {}) {
  const owner = createActiveBusinessOwner(ownerOverrides);
  return withMockedAuthRuntime(
    t,
    {
      users: [owner],
      authResponse: {
        id: owner.authUserId,
        email: owner.email,
        last_sign_in_at: new Date().toISOString(),
      },
    },
    async () => {
      const cookies = createSupabaseSessionCookies(owner.authUserId, owner.email);
      return authenticateSessionTenantContext({ cookies });
    }
  );
}

export async function mintPlatformAdminContextViaServerAuth(t, adminOverrides = {}) {
  const admin = createActivePlatformAdmin(adminOverrides);
  return withMockedAuthRuntime(
    t,
    {
      users: [admin],
      authResponse: {
        id: admin.authUserId,
        email: admin.email,
        last_sign_in_at: new Date().toISOString(),
      },
    },
    async () => {
      const cookies = createSupabaseSessionCookies(admin.authUserId, admin.email);
      return authenticateSessionPlatformAdminContext({ cookies });
    }
  );
}
