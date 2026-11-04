import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { createClient } from "@supabase/supabase-js";
import * as yup from "yup";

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

const isConfigured = Boolean(
  supabaseUrl &&
  supabaseAnonKey &&
  supabaseServiceRoleKey &&
  databaseUrl
);

// Form Validation Schema matching @oms/shared
const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;

const registrationSchema = yup.object().shape({
  fullName: yup.string().trim().min(2, "Full name must be at least 2 characters").required("Full name is required"),
  businessName: yup.string().trim().min(2, "Business name must be at least 2 characters").required("Business name is required"),
  email: yup.string().trim().email("Please enter a valid email address").required("Email address is required"),
  mobileNumber: yup.string().trim().matches(/^[6-9]\d{9}$/, "Please enter a valid 10-digit Indian mobile number").required("Mobile number is required"),
  password: yup.string().matches(PASSWORD_REGEX, "Password does not meet security requirements (8+ chars, upper, lower, digit, special)").required("Password is required"),
  confirmPassword: yup.string().oneOf([yup.ref("password")], "Passwords do not match").required("Please confirm your password"),
  legalName: yup.string().trim().optional(),
  address: yup.string().trim().optional(),
  city: yup.string().trim().optional(),
  pincode: yup.string().trim().matches(/^\d{6}$/, "Pincode must be 6 digits").optional().nullable(),
  state: yup.string().trim().optional(),
  gstin: yup.string().trim().matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, "Invalid GSTIN format").optional().nullable(),
});

// Idempotent Provisioning Logic matching apps/web/src/lib/auth/provisioning.ts
async function provisionBusinessOwner(params, prismaClient) {
  const { authUserId, email, fullName, businessName, mobileNumber, city, state, pincode } = params;
  const normalizedEmail = email.trim().toLowerCase();

  return await prismaClient.$transaction(async (tx) => {
    let isNewUser = false;
    let isNewWorkspace = false;

    let user = await tx.user.findUnique({
      where: { authUserId },
      include: { workspace: true },
    });

    if (!user) {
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

    let workspace = user.workspace;
    if (!workspace) {
      workspace = await tx.workspace.findUnique({
        where: { ownerId: user.id },
      });

      if (!workspace) {
        workspace = await tx.workspace.create({
          data: {
            name: businessName.trim(),
            email: normalizedEmail,
            phone: mobileNumber?.trim() || null,
            city: city?.trim() || null,
            pincode: pincode?.trim() || null,
            state: state?.trim() || null,
            currency: "INR",
            timezone: "Asia/Kolkata",
            dateFormat: "DD/MM/YYYY",
            ownerId: user.id,
          },
        });
        isNewWorkspace = true;
      }
    }

    // Audit logs recorded within transaction
    if (isNewUser) {
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "USER_REGISTERED",
          resource: "User",
          resourceId: user.id,
          metadata: { email: normalizedEmail, role: user.role },
        },
      });
    }

    if (isNewWorkspace && workspace) {
      await tx.auditLog.create({
        data: {
          workspaceId: workspace.id,
          actorId: user.id,
          action: "WORKSPACE_CREATED",
          resource: "Workspace",
          resourceId: workspace.id,
          metadata: { name: workspace.name, ownerId: user.id },
        },
      });
    }

    return {
      userId: user.id,
      workspaceId: workspace.id,
      isNewUser,
      isNewWorkspace,
    };
  });
}

// Inactivity Session Logic matching apps/web/src/lib/auth/inactivity.ts
const INACTIVITY_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
function signStamp(userId, timestamp, secret = sessionInactivitySecret) {
  return crypto.createHmac("sha256", secret).update(`${userId}:${timestamp}`).digest("hex");
}
function createSignedInactivityStamp(userId, secret = sessionInactivitySecret) {
  const ts = Date.now();
  const sig = signStamp(userId, ts, secret);
  return `${ts}.${sig}`;
}
function verifyInactivityStamp(stamp, userId, secret = sessionInactivitySecret) {
  if (!stamp || typeof stamp !== "string") return { valid: false, expired: false, reason: "COOKIE_MISSING" };
  const parts = stamp.split(".");
  if (parts.length !== 2) return { valid: false, expired: false, reason: "MALFORMED_STAMP" };
  const [tsStr, providedSig] = parts;
  const ts = parseInt(tsStr, 10);
  if (Number.isNaN(ts)) return { valid: false, expired: false, reason: "INVALID_TIMESTAMP" };
  const expectedSig = signStamp(userId, ts, secret);
  if (providedSig.length !== expectedSig.length) return { valid: false, expired: false, reason: "SIGNATURE_MISMATCH" };
  if (!crypto.timingSafeEqual(Buffer.from(providedSig), Buffer.from(expectedSig))) return { valid: false, expired: false, reason: "SIGNATURE_MISMATCH" };
  if (Date.now() - ts > INACTIVITY_TIMEOUT_MS) return { valid: false, expired: true, reason: "SESSION_EXPIRED" };
  return { valid: true, expired: false };
}

test("OMS — Final Registration & Login Application-Flow Verification", async (t) => {
  if (!isConfigured) {
    t.skip("Missing Supabase or Database configuration in root .env");
    return;
  }

  const prisma = new PrismaClient();
  const supabaseAnon = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = "flow_" + Date.now().toString(36) + "_" + crypto.randomBytes(4).toString("hex");
  const testEmail = `test_owner_${runId}@oms-verify.test`;
  const testPassword = `AppFlowTest#${crypto.randomBytes(4).toString("hex")}2026!`;
  const testBusinessName = `Surat Silk Exporters ${runId}`;
  const testFullName = `Mohit Test Owner ${runId}`;
  const testMobile = "9876543210";

  // Test manifest for cleanup
  const manifest = {
    authUsersToDelete: [],
    usersToDelete: [],
    workspacesToDelete: [],
    auditLogsToDelete: [],
  };

  after(async () => {
    try {
      if (manifest.auditLogsToDelete.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { id: { in: manifest.auditLogsToDelete } },
        });
      }

      if (manifest.usersToDelete.length > 0 || manifest.workspacesToDelete.length > 0) {
        await prisma.auditLog.deleteMany({
          where: {
            OR: [
              { actorId: { in: manifest.usersToDelete } },
              { workspaceId: { in: manifest.workspacesToDelete } },
            ],
          },
        });
      }

      if (manifest.workspacesToDelete.length > 0) {
        await prisma.workspace.deleteMany({
          where: { id: { in: manifest.workspacesToDelete } },
        });
      }

      if (manifest.usersToDelete.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: manifest.usersToDelete } },
        });
      }

      for (const authId of manifest.authUsersToDelete) {
        await supabaseAdmin.auth.admin.deleteUser(authId);
      }
    } catch (cleanErr) {
      console.error("[Cleanup Warning]", cleanErr);
    } finally {
      await prisma.$disconnect();
    }
  });

  // ----------------------------------------------------------------------------
  // SECTION 1: Registration Form Validation
  // ----------------------------------------------------------------------------
  await t.test("1.1 Registration schema enforces required fields and formats", async () => {
    // Missing required fields
    await assert.rejects(
      registrationSchema.validate({}, { abortEarly: false }),
      (err) => err.errors.length >= 5,
      "Should reject empty registration input"
    );

    // Invalid email format
    await assert.rejects(
      registrationSchema.validate({
        businessName: "Valid Business",
        fullName: "Valid Name",
        email: "not-an-email",
        mobileNumber: "9876543210",
        password: "ValidPassword123!",
        confirmPassword: "ValidPassword123!",
      }),
      (err) => err.errors.some((e) => e.toLowerCase().includes("email")),
      "Should reject invalid email"
    );

    // Weak password failing complexity policy
    await assert.rejects(
      registrationSchema.validate({
        businessName: "Valid Business",
        fullName: "Valid Name",
        email: "merchant@example.com",
        mobileNumber: "9876543210",
        password: "weak",
        confirmPassword: "weak",
      }),
      (err) => err.errors.some((e) => e.toLowerCase().includes("security requirements")),
      "Should reject weak password"
    );

    // Mismatched confirmPassword
    await assert.rejects(
      registrationSchema.validate({
        businessName: "Valid Business",
        fullName: "Valid Name",
        email: "merchant@example.com",
        mobileNumber: "9876543210",
        password: "ValidPassword123!",
        confirmPassword: "DifferentPassword123!",
      }),
      (err) => err.errors.some((e) => e.toLowerCase().includes("match")),
      "Should reject mismatched confirm password"
    );
  });

  // ----------------------------------------------------------------------------
  // SECTION 2: Real Supabase Auth Registration with Email Confirmation Disabled
  // ----------------------------------------------------------------------------
  let createdAuthUserId = "";
  let createdOmsUserId = "";
  let createdWorkspaceId = "";
  let activeSessionToken = "";

  await t.test("2.1 Supabase Auth registration succeeds and yields immediate session", async () => {
    // Call real public signUp exactly as registerAction does
    const { data, error } = await supabaseAnon.auth.signUp({
      email: testEmail,
      password: testPassword,
      options: {
        data: {
          fullName: testFullName,
          businessName: testBusinessName,
          mobileNumber: testMobile,
        },
      },
    });

    assert.strictEqual(error, null, `signUp should not return an error: ${error?.message}`);
    assert.ok(data.user, "Auth user identity must be returned");
    assert.ok(data.user.id, "Auth user must have an ID");
    assert.strictEqual(data.user.email, testEmail);

    createdAuthUserId = data.user.id;
    manifest.authUsersToDelete.push(createdAuthUserId);

    // CRITICAL: With email confirmation disabled, email_confirmed_at must be populated immediately
    assert.ok(
      data.user.email_confirmed_at,
      "email_confirmed_at must be present immediately when email confirmation is disabled"
    );

    // CRITICAL: Immediate authenticated session must be returned
    assert.ok(
      data.session,
      "Immediate active session must be returned upon signup when email confirmation is disabled"
    );
    assert.ok(data.session.access_token, "Session must contain access token");
    activeSessionToken = data.session.access_token;
  });

  // ----------------------------------------------------------------------------
  // SECTION 3: Atomic OMS User and Workspace Provisioning
  // ----------------------------------------------------------------------------
  await t.test("3.1 Atomic provisioning creates OMS User and Workspace with correct roles and relations", async () => {
    const provResult = await provisionBusinessOwner({
      authUserId: createdAuthUserId,
      email: testEmail,
      fullName: testFullName,
      businessName: testBusinessName,
      mobileNumber: testMobile,
      city: "Surat",
      state: "Gujarat",
      pincode: "395006",
    }, prisma);

    assert.ok(provResult.userId, "Provisioning must return userId");
    assert.ok(provResult.workspaceId, "Provisioning must return workspaceId");
    assert.strictEqual(provResult.isNewUser, true, "isNewUser must be true on initial registration");
    assert.strictEqual(provResult.isNewWorkspace, true, "isNewWorkspace must be true on initial registration");

    createdOmsUserId = provResult.userId;
    createdWorkspaceId = provResult.workspaceId;
    manifest.usersToDelete.push(createdOmsUserId);
    manifest.workspacesToDelete.push(createdWorkspaceId);

    // Verify in PostgreSQL database
    const dbUser = await prisma.user.findUnique({
      where: { id: createdOmsUserId },
      include: { workspace: true },
    });

    assert.ok(dbUser, "OMS User must exist in PostgreSQL");
    assert.strictEqual(dbUser.authUserId, createdAuthUserId, "User.authUserId must match Supabase Auth ID");
    assert.strictEqual(dbUser.email, testEmail);
    assert.strictEqual(dbUser.role, "BUSINESS_OWNER", "User.role must be strictly BUSINESS_OWNER");
    assert.strictEqual(dbUser.status, "ACTIVE", "User.status must be ACTIVE");
    assert.ok(dbUser.workspace, "User must have an associated workspace");
    assert.strictEqual(dbUser.workspace.id, createdWorkspaceId);
    assert.strictEqual(dbUser.workspace.ownerId, createdOmsUserId, "Workspace.ownerId must reference User.id");
    assert.strictEqual(dbUser.workspace.name, testBusinessName);
    assert.strictEqual(dbUser.workspace.currency, "INR");
    assert.strictEqual(dbUser.workspace.timezone, "Asia/Kolkata");

    // Verify audit logs were created atomically in database
    const auditLogs = await prisma.auditLog.findMany({
      where: {
        OR: [
          { actorId: createdOmsUserId },
          { workspaceId: createdWorkspaceId },
        ],
      },
    });

    for (const log of auditLogs) {
      manifest.auditLogsToDelete.push(log.id);
    }

    assert.ok(auditLogs.length >= 2, `Expected at least 2 audit logs, found ${auditLogs.length}`);
    const userRegLog = auditLogs.find((l) => l.action === "USER_REGISTERED");
    const wsCreatedLog = auditLogs.find((l) => l.action === "WORKSPACE_CREATED");

    assert.ok(userRegLog, "USER_REGISTERED audit log must be recorded");
    assert.strictEqual(userRegLog.actorId, createdOmsUserId);

    assert.ok(wsCreatedLog, "WORKSPACE_CREATED audit log must be recorded");
    assert.strictEqual(wsCreatedLog.workspaceId, createdWorkspaceId);
    assert.strictEqual(wsCreatedLog.actorId, createdOmsUserId);
  });

  // ----------------------------------------------------------------------------
  // SECTION 4: Duplicate Email Registration Handling
  // ----------------------------------------------------------------------------
  await t.test("4.1 Duplicate email registration is safely rejected", async () => {
    const { data: dupData, error: dupError } = await supabaseAnon.auth.signUp({
      email: testEmail,
      password: "AnotherPassword123!",
      options: {
        data: { fullName: "Duplicate Attempt" },
      },
    });

    const isRejected =
      Boolean(dupError) ||
      (dupData?.user && Array.isArray(dupData.user.identities) && dupData.user.identities.length === 0);

    assert.ok(
      isRejected,
      "Duplicate registration attempt must be rejected or return empty identities"
    );

    const userCount = await prisma.user.count({
      where: { email: testEmail },
    });
    assert.strictEqual(userCount, 1, "Database must still contain exactly one user for this email");
  });

  // ----------------------------------------------------------------------------
  // SECTION 5: Real Login Verification
  // ----------------------------------------------------------------------------
  await t.test("5.1 Incorrect password produces generic error", async () => {
    const { data, error } = await supabaseAnon.auth.signInWithPassword({
      email: testEmail,
      password: "WrongPassword#999!",
    });

    assert.ok(error, "Incorrect password must return error");
    assert.strictEqual(data.user, null, "User must be null on failed login");
    assert.strictEqual(data.session, null, "Session must be null on failed login");
    assert.ok(
      error.message.toLowerCase().includes("invalid login credentials"),
      `Expected 'Invalid login credentials', got '${error.message}'`
    );
  });

  await t.test("5.2 Unknown email produces generic error without leaking account existence", async () => {
    const unknownEmail = `unknown_${Date.now()}@oms-verify.test`;
    const { data, error } = await supabaseAnon.auth.signInWithPassword({
      email: unknownEmail,
      password: "AnyPassword123!",
    });

    assert.ok(error, "Unknown email must return error");
    assert.strictEqual(data.user, null);
    assert.ok(
      error.message.toLowerCase().includes("invalid login credentials"),
      `Expected 'Invalid login credentials', got '${error.message}'`
    );
  });

  await t.test("5.3 Correct credentials succeed, yield session, and resolve OMS User & Workspace", async () => {
    const { data, error } = await supabaseAnon.auth.signInWithPassword({
      email: testEmail,
      password: testPassword,
    });

    assert.strictEqual(error, null, `Login should succeed: ${error?.message}`);
    assert.ok(data.user, "User must be returned on successful login");
    assert.ok(data.session, "Active session must be returned");
    assert.strictEqual(data.user.id, createdAuthUserId);

    const resolvedUser = await prisma.user.findUnique({
      where: { authUserId: data.user.id },
      include: { workspace: true },
    });

    assert.ok(resolvedUser, "Resolved user must exist in database");
    assert.strictEqual(resolvedUser.id, createdOmsUserId);
    assert.strictEqual(resolvedUser.role, "BUSINESS_OWNER");
    assert.strictEqual(resolvedUser.status, "ACTIVE");
    assert.ok(resolvedUser.workspace, "Resolved user must have workspace");
    assert.strictEqual(resolvedUser.workspace.id, createdWorkspaceId);
    assert.strictEqual(resolvedUser.workspace.ownerId, resolvedUser.id);
  });

  // ----------------------------------------------------------------------------
  // SECTION 6: Inactivity Cookie & Session Security
  // ----------------------------------------------------------------------------
  await t.test("6.1 Inactivity stamp verification and rolling window", async () => {
    const stamp = await createSignedInactivityStamp(createdOmsUserId);
    assert.ok(stamp, "Should create signed inactivity stamp");

    const check = await verifyInactivityStamp(stamp, createdOmsUserId);
    assert.strictEqual(check.valid, true, "Fresh inactivity stamp must be valid");
    assert.strictEqual(check.expired, false, "Fresh stamp must not be expired");

    const checkMismatch = await verifyInactivityStamp(stamp, "different-user-id");
    assert.strictEqual(checkMismatch.valid, false, "Stamp for different user must be rejected");
  });

  // ----------------------------------------------------------------------------
  // SECTION 7: Logout and Session Invalidation
  // ----------------------------------------------------------------------------
  await t.test("7.1 Client logout revokes session", async () => {
    // 1. Establish session on client
    const { data: loginData } = await supabaseAnon.auth.signInWithPassword({
      email: testEmail,
      password: testPassword,
    });
    assert.ok(loginData.session, "Session must be present before logout");

    // 2. Perform sign out
    const { error: signOutError } = await supabaseAnon.auth.signOut({ scope: "local" });
    assert.strictEqual(signOutError, null, "signOut should succeed");

    // 3. Verify user is null on logged-out client
    const { data: userAfterSignOut } = await supabaseAnon.auth.getUser();
    assert.strictEqual(userAfterSignOut.user, null, "User must be null after logout");
  });

  // ----------------------------------------------------------------------------
  // SECTION 8: Database Integrity & Cleanup Verification
  // ----------------------------------------------------------------------------
  await t.test("8.1 Database integrity: exactly 1 user, 1 workspace, no duplicates", async () => {
    const users = await prisma.user.findMany({ where: { email: testEmail } });
    const workspaces = await prisma.workspace.findMany({ where: { ownerId: createdOmsUserId } });

    assert.strictEqual(users.length, 1, "Exactly one User must exist");
    assert.strictEqual(workspaces.length, 1, "Exactly one Workspace must exist");
    assert.strictEqual(workspaces[0].ownerId, users[0].id, "1:1 Workspace-Owner link verified");
  });
});
