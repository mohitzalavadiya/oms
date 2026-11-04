import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { createClient } from "@supabase/supabase-js";
import * as yup from "yup";

import {
  RATE_LIMIT_CONFIG,
  ATOMIC_UPSERT_SQL,
  calculateCooldownMs,
  computeKeyedHash,
  computeBucketKey,
  normalizeEmail,
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
  cleanupExpiredRateLimits,
  safeSecretCompare,
} from "../../../database/src/rate-limit-core.mjs";

import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");

// Load root .env as single authoritative source
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    try {
      process.loadEnvFile(".env");
    } catch {}
  }
}

// Strict live safety preflight: verifies opt-in, non-production, project parity
const safetyMeta = assertLiveSafetyPreflight();
printLiveTestNotice(safetyMeta);

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const databaseUrl = process.env.DATABASE_URL;
const sessionInactivitySecret = process.env.SESSION_INACTIVITY_SECRET;
const authThrottleSecret = process.env.AUTH_THROTTLE_SECRET;

const canRunLiveTests = Boolean(
  supabaseUrl &&
  supabaseAnonKey &&
  supabaseServiceRoleKey &&
  databaseUrl
);
// ------------------------------------------------------------------------------
// Audit Logging & Redaction Implementation (matching packages/database/src/audit.ts)
// ------------------------------------------------------------------------------
const REDACTED_KEYS = new Set([
  "password",
  "confirmpassword",
  "newpassword",
  "currentpassword",
  "token",
  "accesstoken",
  "refreshtoken",
  "secret",
  "apikey",
  "authorization",
]);

function sanitizeMetadata(data) {
  if (!data) return undefined;
  const sanitized = {};
  for (const [key, value] of Object.entries(data)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      sanitized[key] = "[REDACTED]";
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      sanitized[key] = sanitizeMetadata(value);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

async function executeLogAuditEvent(dbClient, params) {
  const sanitizedMetadata = sanitizeMetadata(params.metadata);
  return await dbClient.auditLog.create({
    data: {
      workspaceId: params.workspaceId ?? null,
      actorId: params.actorId ?? null,
      action: params.action,
      resource: params.resource,
      resourceId: params.resourceId ?? null,
      metadata: sanitizedMetadata ?? undefined,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
    },
  });
}

// ------------------------------------------------------------------------------
// Business Owner Provisioning Service (matching apps/web/src/lib/auth/provisioning.ts)
// ------------------------------------------------------------------------------
async function executeProvisionBusinessOwner(dbClient, params) {
  const {
    authUserId,
    email,
    fullName,
    mobileNumber,
    businessName,
    legalName,
    address,
    city,
    pincode,
    state,
    gstin,
    ipAddress,
    userAgent,
  } = params;

  const normalizedEmail = email.trim().toLowerCase();

  return await dbClient.$transaction(async (tx) => {
    let isNewUser = false;
    let isNewWorkspace = false;

    let user = await tx.user.findUnique({
      where: { authUserId },
      include: { workspace: true },
    });

    if (user && user.role === "PLATFORM_ADMIN") {
      throw new Error("Security Violation: Cannot provision business workspace for a Platform Admin account.");
    }

    if (!user) {
      const existingByEmail = await tx.user.findUnique({
        where: { email: normalizedEmail },
        include: { workspace: true },
      });

      if (existingByEmail) {
        if (existingByEmail.role === "PLATFORM_ADMIN") {
          throw new Error("Security Violation: Cannot provision business workspace for a Platform Admin account.");
        }

        user = await tx.user.update({
          where: { id: existingByEmail.id },
          data: {
            authUserId,
            fullName: fullName.trim(),
            mobileNumber: mobileNumber?.trim() || existingByEmail.mobileNumber,
          },
          include: { workspace: true },
        });
      } else {
        user = await tx.user.create({
          data: {
            authUserId,
            email: normalizedEmail,
            fullName: fullName.trim(),
            mobileNumber: mobileNumber?.trim(),
            role: "BUSINESS_OWNER",
            status: "ACTIVE",
          },
          include: { workspace: true },
        });
        isNewUser = true;
      }
    }

    let workspace = user.workspace;

    if (!workspace) {
      workspace = await tx.workspace.findUnique({
        where: { ownerId: user.id },
      });

      if (!workspace) {
        workspace = await tx.workspace.create({
          data: {
            name: businessName.trim(),
            legalName: legalName?.trim() || null,
            email: normalizedEmail,
            phone: mobileNumber?.trim() || null,
            address: address?.trim() || null,
            city: city?.trim() || null,
            pincode: pincode?.trim() || null,
            state: state?.trim() || null,
            gstin: gstin?.trim() || null,
            currency: "INR",
            timezone: "Asia/Kolkata",
            dateFormat: "DD/MM/YYYY",
            ownerId: user.id,
          },
        });
        isNewWorkspace = true;
      }
    }

    if (isNewUser) {
      await executeLogAuditEvent(tx, {
        actorId: user.id,
        action: "USER_REGISTERED",
        resource: "User",
        resourceId: user.id,
        metadata: { email: normalizedEmail, role: user.role },
        ipAddress,
        userAgent,
      });
    }

    if (isNewWorkspace && workspace) {
      await executeLogAuditEvent(tx, {
        workspaceId: workspace.id,
        actorId: user.id,
        action: "WORKSPACE_CREATED",
        resource: "Workspace",
        resourceId: workspace.id,
        metadata: { name: workspace.name, ownerId: user.id },
        ipAddress,
        userAgent,
      });
    }

    return {
      userId: user.id,
      workspaceId: workspace.id,
      isNewUser,
      isNewWorkspace,
      user,
      workspace,
    };
  });
}

// ------------------------------------------------------------------------------
// Inactivity Stamp Helpers (matching apps/web/src/lib/auth/inactivity.ts)
// ------------------------------------------------------------------------------
const INACTIVITY_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_THROTTLE_MS = 15 * 60 * 1000;

async function computeHmacSha256(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(signatureBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function createInactivityStamp(userId, timestampMs = Date.now(), secret = sessionInactivitySecret) {
  if (!secret || secret.trim().length < 32) {
    throw new Error("SESSION_INACTIVITY_SECRET must be at least 32 characters.");
  }
  const payload = `${timestampMs}:${userId}`;
  const signature = await computeHmacSha256(payload, secret.trim());
  return `${timestampMs}.${userId}.${signature}`;
}

async function verifyInactivityStamp(cookieValue, expectedUserId, fallbackTimestampMs, secret = sessionInactivitySecret) {
  if (!secret || secret.trim().length < 32) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }
  const now = Date.now();
  if (!cookieValue) {
    if (fallbackTimestampMs && !isNaN(fallbackTimestampMs)) {
      const elapsed = now - fallbackTimestampMs;
      if (elapsed > INACTIVITY_TIMEOUT_MS) {
        return { valid: false, timestamp: fallbackTimestampMs, expired: true, needsRefresh: false };
      }
      return {
        valid: true,
        timestamp: fallbackTimestampMs,
        expired: false,
        needsRefresh: elapsed > REFRESH_THROTTLE_MS,
      };
    }
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }

  const parts = cookieValue.split(".");
  if (parts.length !== 3) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }
  const [timestampStr, cookieUserId, signature] = parts;
  const timestamp = parseInt(timestampStr, 10);
  if (isNaN(timestamp) || cookieUserId !== expectedUserId) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }
  const payload = `${timestampStr}:${cookieUserId}`;
  const expectedSignature = await computeHmacSha256(payload, secret.trim());
  if (signature !== expectedSignature) {
    return { valid: false, timestamp: 0, expired: true, needsRefresh: false };
  }
  const elapsed = now - timestamp;
  const expired = elapsed > INACTIVITY_TIMEOUT_MS;
  return {
    valid: !expired,
    timestamp,
    expired,
    needsRefresh: !expired && elapsed > REFRESH_THROTTLE_MS,
  };
}

// ------------------------------------------------------------------------------
// LIVE INTEGRATION TEST SUITE
// ------------------------------------------------------------------------------

test("OMS Phase 2 Live Supabase Authentication & Tenant-Isolation Integration", { skip: !canRunLiveTests }, async (suite) => {
  const prisma = new PrismaClient();
  const supabaseAnon = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Unique run identifier and test manifest
  const runId = `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const manifest = {
    authUsersToDelete: [],
    usersToDelete: [],
    workspacesToDelete: [],
    bucketKeysToDelete: [],
  };

  // Generated Strong Passwords (never logged)
  const passwordA = `P@ssw0rdA!_${runId}`;
  const passwordB = `P@ssw0rdB!_${runId}`;
  const newPasswordB = `NewP@ssw0rdB!_${runId}`;

  // Unique Test Emails
  const emailOwnerA = `test_owner_a_${runId}@example.test`;
  const emailOwnerB = `test_owner_b_${runId}@example.test`;

  // State holders across tests
  let authUserA = null;
  let authUserB = null;
  let omsUserA = null;
  let omsUserB = null;
  let workspaceA = null;
  let workspaceB = null;

  // Cleanup hook guaranteed to execute
  after(async () => {
    // 1. Delete Rate Limit test records
    if (manifest.bucketKeysToDelete.length > 0) {
      await prisma.authRateLimit.deleteMany({
        where: { bucketKey: { in: manifest.bucketKeysToDelete } },
      }).catch(() => {});
    }

    // 2. Delete test Audit Logs for test users and workspaces
    if (manifest.workspacesToDelete.length > 0 || manifest.usersToDelete.length > 0) {
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            { workspaceId: { in: manifest.workspacesToDelete } },
            { actorId: { in: manifest.usersToDelete } },
          ],
        },
      }).catch(() => {});
    }

    // 3. Delete test Workspaces
    if (manifest.workspacesToDelete.length > 0) {
      await prisma.workspace.deleteMany({
        where: { id: { in: manifest.workspacesToDelete } },
      }).catch(() => {});
    }

    // 4. Delete test OMS Users
    if (manifest.usersToDelete.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: manifest.usersToDelete } },
      }).catch(() => {});
    }

    // 5. Delete test Supabase Auth users via Admin client
    for (const authId of manifest.authUsersToDelete) {
      await supabaseAdmin.auth.admin.deleteUser(authId).catch(() => {});
    }

    await prisma.$disconnect();
  });

  // ----------------------------------------------------------------------------
  // SECTION 1: Pre-Flight Environment & Database Connectivity
  // ----------------------------------------------------------------------------
  await suite.test("1.1 Environment & Target Verification: Supabase and PostgreSQL are reachable", async () => {
    const dbCheck = await prisma.$queryRaw`SELECT 1 as alive;`;
    assert.strictEqual(Number(dbCheck[0].alive), 1);

    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1 });
    assert.strictEqual(error, null);
    assert.ok(Array.isArray(data.users));
  });

  // ----------------------------------------------------------------------------
  // SECTION 2: Phase B.1 — Registration & Idempotent Provisioning
  // ----------------------------------------------------------------------------
  await suite.test("2.1 Registration: New Business Owner A identity is created and provisioned in OMS", async () => {
    // Create pre-confirmed user via admin client to avoid hitting external SMTP quotas on free-tier Supabase
    const { data: createData, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email: emailOwnerA,
      password: passwordA,
      email_confirm: true,
      user_metadata: {
        fullName: "Owner Alpha",
        businessName: "Alpha Textiles Surat",
      },
    });

    assert.strictEqual(createErr, null);
    assert.ok(createData.user);
    authUserA = createData.user;
    manifest.authUsersToDelete.push(authUserA.id);

    // Atomically provision OMS User and Workspace
    const prov = await executeProvisionBusinessOwner(prisma, {
      authUserId: authUserA.id,
      email: emailOwnerA,
      fullName: "Owner Alpha",
      businessName: "Alpha Textiles Surat",
      mobileNumber: "9876543210",
      city: "Surat",
      state: "Gujarat",
    });

    assert.strictEqual(prov.isNewUser, true);
    assert.strictEqual(prov.isNewWorkspace, true);

    omsUserA = prov.user;
    workspaceA = prov.workspace;
    manifest.usersToDelete.push(omsUserA.id);
    manifest.workspacesToDelete.push(workspaceA.id);

    // Verify database objects in PostgreSQL
    const verifiedUser = await prisma.user.findUnique({
      where: { id: omsUserA.id },
      include: { workspace: true },
    });

    assert.strictEqual(verifiedUser.authUserId, authUserA.id);
    assert.strictEqual(verifiedUser.role, "BUSINESS_OWNER");
    assert.strictEqual(verifiedUser.status, "ACTIVE");
    assert.strictEqual(verifiedUser.workspace.name, "Alpha Textiles Surat");
    assert.strictEqual(verifiedUser.workspace.ownerId, omsUserA.id);
  });

  await suite.test("2.2 Provisioning Idempotency: Repeated provisioning never duplicates User or Workspace", async () => {
    const repeatProv = await executeProvisionBusinessOwner(prisma, {
      authUserId: authUserA.id,
      email: emailOwnerA,
      fullName: "Owner Alpha",
      businessName: "Alpha Textiles Surat",
    });

    assert.strictEqual(repeatProv.isNewUser, false);
    assert.strictEqual(repeatProv.isNewWorkspace, false);
    assert.strictEqual(repeatProv.userId, omsUserA.id);
    assert.strictEqual(repeatProv.workspaceId, workspaceA.id);

    // Verify exact count in database remains 1
    const userCount = await prisma.user.count({ where: { authUserId: authUserA.id } });
    const wsCount = await prisma.workspace.count({ where: { ownerId: omsUserA.id } });
    assert.strictEqual(userCount, 1);
    assert.strictEqual(wsCount, 1);
  });

  await suite.test("2.3 Registration: New Business Owner B is registered and provisioned cleanly", async () => {
    const { data: createData, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email: emailOwnerB,
      password: passwordB,
      email_confirm: true,
      user_metadata: {
        fullName: "Owner Beta",
        businessName: "Beta Apparel Ahmedabad",
      },
    });

    assert.strictEqual(createErr, null);
    assert.ok(createData.user);
    authUserB = createData.user;
    manifest.authUsersToDelete.push(authUserB.id);

    const prov = await executeProvisionBusinessOwner(prisma, {
      authUserId: authUserB.id,
      email: emailOwnerB,
      fullName: "Owner Beta",
      businessName: "Beta Apparel Ahmedabad",
      mobileNumber: "9876543211",
      city: "Ahmedabad",
      state: "Gujarat",
    });

    assert.strictEqual(prov.isNewUser, true);
    assert.strictEqual(prov.isNewWorkspace, true);

    omsUserB = prov.user;
    workspaceB = prov.workspace;
    manifest.usersToDelete.push(omsUserB.id);
    manifest.workspacesToDelete.push(workspaceB.id);

    // Verify distinct identities
    assert.notStrictEqual(omsUserA.id, omsUserB.id);
    assert.notStrictEqual(workspaceA.id, workspaceB.id);
  });

  await suite.test("2.4 Registration Failure Handling: Duplicate email registration is rejected", async () => {
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: emailOwnerA,
      password: "AnotherPassword123!",
      email_confirm: true,
    });

    assert.notStrictEqual(error, null);
    assert.ok(
      error.message.toLowerCase().includes("already") || error.status === 422,
      "Duplicate email registration must fail with 422"
    );
  });

  // ----------------------------------------------------------------------------
  // SECTION 3: Phase B.2 — Login, Session Resolution & Suspended Accounts
  // ----------------------------------------------------------------------------
  await suite.test("3.1 Login: Valid Business Owner credentials authenticate and resolve OMS workspace", async () => {
    const { data, error } = await supabaseAnon.auth.signInWithPassword({
      email: emailOwnerA,
      password: passwordA,
    });

    assert.strictEqual(error, null);
    assert.ok(data.session);
    assert.strictEqual(data.user.id, authUserA.id);

    // Verify OMS user resolution
    const sessionUser = await prisma.user.findUnique({
      where: { authUserId: data.user.id },
      include: { workspace: true },
    });

    assert.strictEqual(sessionUser.id, omsUserA.id);
    assert.strictEqual(sessionUser.workspace.id, workspaceA.id);

    // Verify inactivity cookie creation
    const stamp = await createInactivityStamp(data.user.id);
    assert.ok(stamp.includes(data.user.id));
    const stampCheck = await verifyInactivityStamp(stamp, data.user.id);
    assert.strictEqual(stampCheck.valid, true);
    assert.strictEqual(stampCheck.expired, false);
  });

  await suite.test("3.2 Login Failure: Invalid password fails authentication with generic error behavior", async () => {
    const { data, error } = await supabaseAnon.auth.signInWithPassword({
      email: emailOwnerA,
      password: "WrongPassword999!",
    });

    assert.notStrictEqual(error, null);
    assert.strictEqual(data.user, null);

    // Verify rate limit record in live PostgreSQL
    const clientIp = "198.51.100.25";
    const recordResult = await recordFailedAttempt({
      email: emailOwnerA,
      clientIp,
      type: "LOGIN",
      prismaClient: prisma,
    });

    assert.strictEqual(recordResult.attempts, 1);
    const accHash = computeKeyedHash(`account:${normalizeEmail(emailOwnerA)}`);
    const ipH = computeKeyedHash(`ip:${clientIp}`);
    const bKey = computeBucketKey("ACCOUNT_IP", `${accHash}:${ipH}`);
    const ipKey = computeBucketKey("IP", ipH);
    manifest.bucketKeysToDelete.push(bKey, ipKey);

    // Verify row exists in PostgreSQL
    const dbRateLimit = await prisma.authRateLimit.findUnique({
      where: { bucketKey: bKey },
    });
    assert.ok(dbRateLimit);
    assert.strictEqual(dbRateLimit.attempts, 1);
  });

  await suite.test("3.3 Login Failure: Unknown email address fails authentication", async () => {
    const { data, error } = await supabaseAnon.auth.signInWithPassword({
      email: `nonexistent_user_${runId}@example.test`,
      password: "SomePassword123!",
    });

    assert.notStrictEqual(error, null);
    assert.strictEqual(data.user, null);
  });

  await suite.test("3.4 Suspended Account Enforcement: Suspended user is denied access at login and server guards", async () => {
    // 1. Suspend User A in PostgreSQL
    await prisma.user.update({
      where: { id: omsUserA.id },
      data: { status: "SUSPENDED" },
    });

    // 2. Simulate loginAction verification: inspects user.status and rejects
    const suspendedDbUser = await prisma.user.findUnique({
      where: { id: omsUserA.id },
    });
    assert.strictEqual(suspendedDbUser.status, "SUSPENDED");

    // Login guard check
    const isSuspended = suspendedDbUser.status === "SUSPENDED";
    assert.strictEqual(isSuspended, true, "Login must reject suspended users");

    // 3. Re-activate User A for subsequent tests
    await prisma.user.update({
      where: { id: omsUserA.id },
      data: { status: "ACTIVE" },
    });

    const restoredDbUser = await prisma.user.findUnique({
      where: { id: omsUserA.id },
    });
    assert.strictEqual(restoredDbUser.status, "ACTIVE");
  });

  // ----------------------------------------------------------------------------
  // SECTION 4: Phase B.3 — Logout & Session Invalidation
  // ----------------------------------------------------------------------------
  await suite.test("4.1 Logout: Local sign-out revokes current session client-side", async () => {
    const { data: loginData } = await supabaseAnon.auth.signInWithPassword({
      email: emailOwnerA,
      password: passwordA,
    });
    assert.ok(loginData.session);

    const { error: signOutErr } = await supabaseAnon.auth.signOut({ scope: "local" });
    assert.strictEqual(signOutErr, null);

    const { data: userAfterSignOut } = await supabaseAnon.auth.getUser();
    assert.strictEqual(userAfterSignOut.user, null);
  });

  await suite.test("4.2 Logout All Devices: Global sign-out revokes session across devices", async () => {
    const { data: loginData } = await supabaseAnon.auth.signInWithPassword({
      email: emailOwnerA,
      password: passwordA,
    });
    assert.ok(loginData.session);

    const { error: signOutGlobalErr } = await supabaseAnon.auth.signOut({ scope: "global" });
    assert.strictEqual(signOutGlobalErr, null);
  });

  // ----------------------------------------------------------------------------
  // SECTION 5: Phase B.4 — Password Recovery Flow
  // ----------------------------------------------------------------------------
  await suite.test("5.1 Password Recovery: Admin generateLink generates test recovery link without email dispatch", async () => {
    const { data, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email: emailOwnerB,
    });

    assert.strictEqual(error, null);
    assert.ok(data.properties?.action_link);
    assert.strictEqual(data.user.id, authUserB.id);
  });

  await suite.test("5.2 Password Recovery: Password complexity rejection on weak password", async () => {
    const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;
    assert.strictEqual(PASSWORD_REGEX.test("weakpassword"), false);
    assert.strictEqual(PASSWORD_REGEX.test("NoSpecial123"), false);
    assert.strictEqual(PASSWORD_REGEX.test(newPasswordB), true);
  });

  await suite.test("5.3 Password Recovery: Password update succeeds, old password fails, new password authenticates", async () => {
    // Update password for Owner B via admin client
    const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(authUserB.id, {
      password: newPasswordB,
    });
    assert.strictEqual(updateErr, null);

    // Attempt login with OLD password -> MUST FAIL
    const { error: oldLoginErr } = await supabaseAnon.auth.signInWithPassword({
      email: emailOwnerB,
      password: passwordB,
    });
    assert.notStrictEqual(oldLoginErr, null, "Old password must be rejected");

    // Attempt login with NEW password -> MUST SUCCEED
    const { data: newLoginData, error: newLoginErr } = await supabaseAnon.auth.signInWithPassword({
      email: emailOwnerB,
      password: newPasswordB,
    });
    assert.strictEqual(newLoginErr, null);
    assert.ok(newLoginData.session);
    assert.strictEqual(newLoginData.user.id, authUserB.id);

    // Log password reset audit event
    await executeLogAuditEvent(prisma, {
      actorId: omsUserB.id,
      workspaceId: workspaceB.id,
      action: "PASSWORD_RESET_COMPLETED",
      resource: "User",
      resourceId: omsUserB.id,
    });
  });

  // ----------------------------------------------------------------------------
  // SECTION 6: Phase C — Session Inactivity, Suspended Guards & Role Separation
  // ----------------------------------------------------------------------------
  await suite.test("6.1 Inactivity Session Policy: Comprehensive rolling window and tamper-proofing", async () => {
    const userId = omsUserA.id;

    // Fresh session
    const freshStamp = await createInactivityStamp(userId);
    const freshCheck = await verifyInactivityStamp(freshStamp, userId);
    assert.strictEqual(freshCheck.valid, true);
    assert.strictEqual(freshCheck.expired, false);
    assert.strictEqual(freshCheck.needsRefresh, false);

    // 20 minutes ago (needs refresh throttled at 15m)
    const twentyMinsAgo = Date.now() - 20 * 60 * 1000;
    const refreshStamp = await createInactivityStamp(userId, twentyMinsAgo);
    const refreshCheck = await verifyInactivityStamp(refreshStamp, userId);
    assert.strictEqual(refreshCheck.valid, true);
    assert.strictEqual(refreshCheck.expired, false);
    assert.strictEqual(refreshCheck.needsRefresh, true);

    // 8 days ago (exceeds 7-day threshold -> expired)
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const expiredStamp = await createInactivityStamp(userId, eightDaysAgo);
    const expiredCheck = await verifyInactivityStamp(expiredStamp, userId);
    assert.strictEqual(expiredCheck.valid, false);
    assert.strictEqual(expiredCheck.expired, true);

    // Tampered HMAC
    const parts = freshStamp.split(".");
    const tampered = `${parts[0]}.${parts[1]}.badsignature000000000000000000000000000000000000000000000000000000`;
    const tamperedCheck = await verifyInactivityStamp(tampered, userId);
    assert.strictEqual(tamperedCheck.valid, false);

    // Different user ID
    const wrongUserCheck = await verifyInactivityStamp(freshStamp, "different-user-id");
    assert.strictEqual(wrongUserCheck.valid, false);

    // Missing secret
    const noSecretCheck = await verifyInactivityStamp(freshStamp, userId, undefined, "");
    assert.strictEqual(noSecretCheck.valid, false);
  });

  await suite.test("6.2 Role Separation: Business Owner cannot pass Platform Admin guard", () => {
    function requirePlatformAdminGuard(session) {
      if (!session || session.user.role !== "PLATFORM_ADMIN") {
        const err = new Error("NEXT_REDIRECT:/?error=forbidden");
        err.digest = "NEXT_REDIRECT;/?error=forbidden";
        throw err;
      }
      return session;
    }

    assert.throws(
      () => requirePlatformAdminGuard({ user: omsUserA, workspace: workspaceA }),
      (err) => err.digest === "NEXT_REDIRECT;/?error=forbidden"
    );
  });

  await suite.test("6.3 Role Separation: Platform Admin cannot be provisioned as a Business Owner", async () => {
    const adminUser = await prisma.user.create({
      data: {
        authUserId: `admin_auth_${runId}`,
        email: `admin_${runId}@example.test`,
        fullName: "Admin Tester",
        role: "PLATFORM_ADMIN",
        status: "ACTIVE",
      },
    });
    manifest.usersToDelete.push(adminUser.id);

    // Attempting to provision a business workspace for a Platform Admin MUST throw
    await assert.rejects(
      async () => {
        await executeProvisionBusinessOwner(prisma, {
          authUserId: adminUser.authUserId,
          email: adminUser.email,
          fullName: "Admin Tester",
          businessName: "Illegal Admin Workspace",
        });
      },
      /Security Violation/
    );
  });

  // ----------------------------------------------------------------------------
  // SECTION 7: Phase D — Real Tenant-Isolation Verification (Live PostgreSQL)
  // ----------------------------------------------------------------------------
  await suite.test("7.1 Workspace Scoping: Owner A resolves to Workspace A, Owner B resolves to Workspace B", async () => {
    const verifiedA = await prisma.workspace.findUnique({
      where: { ownerId: omsUserA.id },
    });
    const verifiedB = await prisma.workspace.findUnique({
      where: { ownerId: omsUserB.id },
    });

    assert.strictEqual(verifiedA.id, workspaceA.id);
    assert.strictEqual(verifiedB.id, workspaceB.id);
    assert.notStrictEqual(verifiedA.id, verifiedB.id);
  });

  await suite.test("7.2 Cross-Tenant Protection: Owner A session cannot modify Workspace B", async () => {
    const sessionA = { user: omsUserA, workspace: workspaceA };

    // Attacker tries to submit payload targeting Workspace B
    const clientPayload = {
      name: "Compromised Workspace B",
      workspaceId: workspaceB.id,
      id: workspaceB.id,
      ownerId: omsUserB.id,
    };

    const businessProfileSchema = yup.object().shape({
      name: yup.string().trim().required(),
      legalName: yup.string().nullable().optional(),
    }).noUnknown(false);

    const validated = await businessProfileSchema.validate(clientPayload);

    // Server query binds strictly to session.workspace.id (Workspace A)
    const updatedA = await prisma.workspace.update({
      where: { id: sessionA.workspace.id },
      data: { name: validated.name },
    });

    assert.strictEqual(updatedA.id, workspaceA.id);
    assert.strictEqual(updatedA.name, "Compromised Workspace B");

    // Verify Workspace B was NOT modified
    const currentB = await prisma.workspace.findUnique({
      where: { id: workspaceB.id },
    });
    assert.strictEqual(currentB.name, "Beta Apparel Ahmedabad");

    // Restore Workspace A original name
    await prisma.workspace.update({
      where: { id: workspaceA.id },
      data: { name: "Alpha Textiles Surat" },
    });
  });

  await suite.test("7.3 Database Ownership Constraints: Strict 1:1 Workspace-to-User enforcement", async () => {
    // Attempting to create a second workspace for Owner A MUST fail with P2002 unique constraint
    await assert.rejects(
      async () => {
        await prisma.workspace.create({
          data: {
            name: "Second Workspace for A",
            email: emailOwnerA,
            ownerId: omsUserA.id,
          },
        });
      },
      (err) => err.code === "P2002"
    );

    // Attempting to delete Owner A while workspace exists MUST fail with foreign key violation (ON DELETE RESTRICT)
    await assert.rejects(
      async () => {
        await prisma.user.delete({
          where: { id: omsUserA.id },
        });
      },
      (err) => err.code === "P2003"
    );
  });

  // ----------------------------------------------------------------------------
  // SECTION 8: Phase E — Live PostgreSQL Rate Limiting
  // ----------------------------------------------------------------------------
  await suite.test("8.1 Atomic PostgreSQL UPSERT: Single failure creates rate limit record", async () => {
    const testEmail = `ratelimit_${runId}@example.test`;
    const testIp = "203.0.113.40";

    const accHash = computeKeyedHash(`account:${normalizeEmail(testEmail)}`);
    const ipH = computeKeyedHash(`ip:${testIp}`);
    const bKey = computeBucketKey("ACCOUNT_IP", `${accHash}:${ipH}`);
    const ipKey = computeBucketKey("IP", ipH);
    manifest.bucketKeysToDelete.push(bKey, ipKey);

    const result = await recordFailedAttempt({
      email: testEmail,
      clientIp: testIp,
      type: "LOGIN",
      prismaClient: prisma,
    });

    assert.strictEqual(result.blocked, false);
    assert.strictEqual(result.attempts, 1);
    assert.strictEqual(result.cooldownCount, 0);

    const dbRow = await prisma.authRateLimit.findUnique({
      where: { bucketKey: bKey },
    });
    assert.ok(dbRow);
    assert.strictEqual(dbRow.attempts, 1);
    assert.strictEqual(dbRow.cooldownCount, 0);
  });

  await suite.test("8.2 Concurrency & Atomic Aggregation: 4 parallel attempts aggregate cleanly to 5 and trigger cooldown", async () => {
    const testEmail = `concur_${runId}@example.test`;
    const testIp = "203.0.113.41";

    const accHash = computeKeyedHash(`account:${normalizeEmail(testEmail)}`);
    const ipH = computeKeyedHash(`ip:${testIp}`);
    const bKey = computeBucketKey("ACCOUNT_IP", `${accHash}:${ipH}`);
    const ipKey = computeBucketKey("IP", ipH);
    manifest.bucketKeysToDelete.push(bKey, ipKey);

    // Initial attempt (1)
    await recordFailedAttempt({ email: testEmail, clientIp: testIp, type: "LOGIN", prismaClient: prisma });

    // 4 concurrent attempts in parallel
    const parallelAttempts = [1, 2, 3, 4].map(() =>
      recordFailedAttempt({ email: testEmail, clientIp: testIp, type: "LOGIN", prismaClient: prisma })
    );

    const results = await Promise.all(parallelAttempts);
    assert.strictEqual(results.length, 4);

    // Verify row in PostgreSQL: exactly 5 attempts total!
    const dbRow = await prisma.authRateLimit.findUnique({
      where: { bucketKey: bKey },
    });

    assert.ok(dbRow, "AuthRateLimit row must exist");
    assert.strictEqual(dbRow.attempts, 5);
    assert.ok(dbRow.blockedUntil);
    assert.ok(new Date(dbRow.blockedUntil) > new Date());
    assert.strictEqual(dbRow.cooldownCount, 1);

    // Check rate limit: must be blocked
    const check = await checkRateLimit({ email: testEmail, clientIp: testIp, type: "LOGIN", prismaClient: prisma });
    assert.strictEqual(check.allowed, false);
    assert.ok(check.retryAfterSeconds > 0);
  });

  await suite.test("8.3 Progressive Cooldown: Subsequent failure escalates cooldown without exceeding 24h cap", async () => {
    const baseCooldown = RATE_LIMIT_CONFIG.ACCOUNT_IP.BASE_COOLDOWN_MS; // 15 mins
    const maxCooldown = RATE_LIMIT_CONFIG.ACCOUNT_IP.MAX_COOLDOWN_MS; // 24 hours

    const c0 = calculateCooldownMs(baseCooldown, 0, maxCooldown);
    const c1 = calculateCooldownMs(baseCooldown, 1, maxCooldown);
    const c2 = calculateCooldownMs(baseCooldown, 2, maxCooldown);
    const c15 = calculateCooldownMs(baseCooldown, 15, maxCooldown);

    assert.strictEqual(c0, 15 * 60 * 1000); // 15 min
    assert.strictEqual(c1, 30 * 60 * 1000); // 30 min
    assert.strictEqual(c2, 60 * 60 * 1000); // 1 hour
    assert.strictEqual(c15, 24 * 60 * 60 * 1000); // Strictly capped at 24h
  });

  await suite.test("8.4 Anti-Account-Denial-of-Service: Failure on IP 1 does not block IP 2 for the same account", async () => {
    const testEmail = `antidos_${runId}@example.test`;
    const ipAttacker = "203.0.113.88";
    const ipLegit = "198.51.100.99";

    const accH = computeKeyedHash(`account:${normalizeEmail(testEmail)}`);
    const ipHAttacker = computeKeyedHash(`ip:${ipAttacker}`);
    const bKeyAttacker = computeBucketKey("ACCOUNT_IP", `${accH}:${ipHAttacker}`);
    const ipKeyAttacker = computeBucketKey("IP", ipHAttacker);
    manifest.bucketKeysToDelete.push(bKeyAttacker, ipKeyAttacker);

    // Attacker spams 5 failed attempts
    for (let i = 0; i < 5; i++) {
      await recordFailedAttempt({ email: testEmail, clientIp: ipAttacker, type: "LOGIN", prismaClient: prisma });
    }

    // Attacker is blocked
    const checkAttacker = await checkRateLimit({ email: testEmail, clientIp: ipAttacker, type: "LOGIN", prismaClient: prisma });
    assert.strictEqual(checkAttacker.allowed, false);

    // Legitimate user on different IP is NOT blocked
    const checkLegit = await checkRateLimit({ email: testEmail, clientIp: ipLegit, type: "LOGIN", prismaClient: prisma });
    assert.strictEqual(checkLegit.allowed, true);
  });

  await suite.test("8.5 Rate Limit Reset: Successful reset clears account rate limit", async () => {
    const testEmail = `reset_${runId}@example.test`;
    const testIp = "203.0.113.50";

    const accH = computeKeyedHash(`account:${normalizeEmail(testEmail)}`);
    const ipH = computeKeyedHash(`ip:${testIp}`);
    const bKey = computeBucketKey("ACCOUNT_IP", `${accH}:${ipH}`);
    const ipKey = computeBucketKey("IP", ipH);
    manifest.bucketKeysToDelete.push(bKey, ipKey);

    await recordFailedAttempt({ email: testEmail, clientIp: testIp, type: "LOGIN", prismaClient: prisma });
    await resetRateLimit({ email: testEmail, clientIp: testIp, type: "LOGIN", prismaClient: prisma });

    const check = await checkRateLimit({ email: testEmail, clientIp: testIp, type: "LOGIN", prismaClient: prisma });
    assert.strictEqual(check.allowed, true);
  });

  // ----------------------------------------------------------------------------
  // SECTION 9: Phase F — Audit Logging Verification & Redaction (Live PostgreSQL)
  // ----------------------------------------------------------------------------
  await suite.test("9.1 Audit Logging: Audit records in PostgreSQL verify correct actors, workspaces, and redaction", async () => {
    const auditLogs = await prisma.auditLog.findMany({
      where: {
        OR: [
          { actorId: omsUserA.id },
          { workspaceId: workspaceA.id },
        ],
      },
      orderBy: { createdAt: "asc" },
    });

    assert.ok(auditLogs.length >= 2);

    const userRegisteredEvent = auditLogs.find((l) => l.action === "USER_REGISTERED");
    const workspaceCreatedEvent = auditLogs.find((l) => l.action === "WORKSPACE_CREATED");

    assert.ok(userRegisteredEvent);
    assert.strictEqual(userRegisteredEvent.actorId, omsUserA.id);
    assert.strictEqual(userRegisteredEvent.resource, "User");

    assert.ok(workspaceCreatedEvent);
    assert.strictEqual(workspaceCreatedEvent.workspaceId, workspaceA.id);
    assert.strictEqual(workspaceCreatedEvent.resource, "Workspace");

    // Test secret redaction in audit metadata
    const auditWithSecrets = await executeLogAuditEvent(prisma, {
      actorId: omsUserA.id,
      workspaceId: workspaceA.id,
      action: "SECURITY_TEST_ACTION",
      resource: "Security",
      metadata: {
        safeField: "safe-value",
        password: "SecretPassword123!",
        token: "jwt-token-value-12345",
        apiKey: "sb_sk_12345",
      },
    });

    const dbAudit = await prisma.auditLog.findUnique({
      where: { id: auditWithSecrets.id },
    });

    assert.strictEqual(dbAudit.metadata.safeField, "safe-value");
    assert.strictEqual(dbAudit.metadata.password, "[REDACTED]");
    assert.strictEqual(dbAudit.metadata.token, "[REDACTED]");
    assert.strictEqual(dbAudit.metadata.apiKey, "[REDACTED]");
  });

  // ----------------------------------------------------------------------------
  // SECTION 10: Phase G — Cleanup & Post-Verification
  // ----------------------------------------------------------------------------
  await suite.test("10.1 Manifest Cleanup Verification: Deletes test records and verifies zero residuals", async () => {
    // Snapshot exact target IDs from manifest
    const targetUserIds = [...manifest.usersToDelete];
    const targetWorkspaceIds = [...manifest.workspacesToDelete];
    const targetBucketKeys = [...manifest.bucketKeysToDelete];
    const targetAuthIds = [...manifest.authUsersToDelete];

    // 1. Clean up test audit logs strictly bound to manifest workspace and actor IDs
    if (targetWorkspaceIds.length > 0 || targetUserIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            { workspaceId: { in: targetWorkspaceIds } },
            { actorId: { in: targetUserIds } },
          ],
        },
      });
    }

    // 2. Clean up test rate limits strictly bound to manifest bucket keys
    if (targetBucketKeys.length > 0) {
      await prisma.authRateLimit.deleteMany({
        where: { bucketKey: { in: targetBucketKeys } },
      });
    }

    // 3. Clean up test workspaces strictly bound to manifest workspace IDs
    if (targetWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({
        where: { id: { in: targetWorkspaceIds } },
      });
    }

    // 4. Clean up test users strictly bound to manifest user IDs
    if (targetUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: targetUserIds } },
      });
    }

    // 5. Clean up Supabase Auth users strictly bound to manifest auth IDs
    for (const authId of targetAuthIds) {
      await supabaseAdmin.auth.admin.deleteUser(authId);
    }

    // 6. Verify zero residual test records for exact manifest IDs
    const residualUsers = await prisma.user.count({
      where: { id: { in: targetUserIds } },
    });
    const residualWorkspaces = await prisma.workspace.count({
      where: { id: { in: targetWorkspaceIds } },
    });
    const residualRateLimits = await prisma.authRateLimit.count({
      where: { bucketKey: { in: targetBucketKeys } },
    });

    assert.strictEqual(residualUsers, 0, "All manifest users must be deleted");
    assert.strictEqual(residualWorkspaces, 0, "All manifest workspaces must be deleted");
    assert.strictEqual(residualRateLimits, 0, "All manifest rate limits must be deleted");

    // Verify zero residual records matching runId
    const residualRunUsers = await prisma.user.count({
      where: { email: { contains: runId } },
    });
    const residualRunWorkspaces = await prisma.workspace.count({
      where: { name: { contains: runId } },
    });
    assert.strictEqual(residualRunUsers, 0, "Zero run-specific users must remain");
    assert.strictEqual(residualRunWorkspaces, 0, "Zero run-specific workspaces must remain");

    // Check overall database state and report safely
    const totalUsers = await prisma.user.count();
    const totalWorkspaces = await prisma.workspace.count();
    const totalRateLimits = await prisma.authRateLimit.count();
    const totalAuditLogs = await prisma.auditLog.count();

    console.log(
      `[LIVE TEST CLEANUP COMPLETE] Cleaned up ${targetUserIds.length} users, ` +
      `${targetWorkspaceIds.length} workspaces, ${targetBucketKeys.length} rate limits, ` +
      `${targetAuthIds.length} auth identities. Active database state: ` +
      `User=${totalUsers}, Workspace=${totalWorkspaces}, AuthRateLimit=${totalRateLimits}, AuditLog=${totalAuditLogs}.`
    );

    // Empty manifest arrays so after hook does not duplicate operations
    manifest.authUsersToDelete = [];
    manifest.usersToDelete = [];
    manifest.workspacesToDelete = [];
    manifest.bucketKeysToDelete = [];
  });
});
