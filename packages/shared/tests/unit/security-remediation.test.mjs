import test from "node:test";
import assert from "node:assert/strict";
import { PASSWORD_REGEX, isPasswordExpired, passwordValidation } from "@oms/shared";
import {
  AMAZON_SECURITY_EMAIL,
  calculateAmazonNotificationDeadline,
  createSecurityIncident,
  isAmazonNotificationEscalationDue,
  recordAmazonSecurityNotification,
} from "@oms/database";

test("Amazon SP-API Security Remediation — Password, Expiry & 24h Incident Notification", async (t) => {
  await t.test("1. Enforces 12-char minimum and special-character password policy", async () => {
    assert.equal(PASSWORD_REGEX.MIN_LENGTH, 12);
    assert.equal(PASSWORD_REGEX.MAX_AGE_DAYS, 365);

    await assert.rejects(() => passwordValidation.validate("Short1!a"), /at least 12 characters/);
    await assert.rejects(() => passwordValidation.validate("NoSpecial12345"), /special character/);
    await assert.doesNotReject(() => passwordValidation.validate("ValidPass123!"));
  });

  await t.test("2. Enforces 365-day password expiration policy", () => {
    const now = new Date("2026-12-12T00:00:00Z");
    const day364 = new Date(now.getTime() - 364 * 24 * 60 * 60 * 1000);
    const day365 = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);

    assert.equal(isPasswordExpired(null, now), true);
    assert.equal(isPasswordExpired(day364, now), false);
    assert.equal(isPasswordExpired(day365, now), true);
  });

  await t.test("3. Calculates 24-hour Amazon notification deadline and 4h escalation lead", () => {
    assert.equal(AMAZON_SECURITY_EMAIL, "security@amazon.com");
    const detectedAt = new Date("2026-12-12T10:00:00Z");
    const deadline = calculateAmazonNotificationDeadline(detectedAt);
    assert.equal(deadline.toISOString(), "2026-12-13T10:00:00.000Z");

    const baseIncident = {
      involvesAmazonInformation: true,
      amazonNotifyDeadlineAt: deadline,
      amazonNotifiedAt: null,
    };

    assert.equal(
      isAmazonNotificationEscalationDue(baseIncident, new Date("2026-12-13T05:59:59Z")),
      false
    );
    assert.equal(
      isAmazonNotificationEscalationDue(baseIncident, new Date("2026-12-13T06:00:00Z")),
      true
    );
    assert.equal(
      isAmazonNotificationEscalationDue(
        { ...baseIncident, amazonNotifiedAt: new Date("2026-12-13T07:00:00Z") },
        new Date("2026-12-13T08:00:00Z")
      ),
      false
    );
  });

  await t.test("4. Rejects forged or non-PlatformAdmin context on security incident mutations", async () => {
    const forgedCtx = { kind: "BUSINESS_OWNER", actorId: "user-1", workspaceId: "ws-1" };
    await assert.rejects(() =>
      createSecurityIncident(forgedCtx, {
        incidentCode: "INC-2026-001",
        severity: "CRITICAL",
        title: "Test",
        summary: "Test",
        detectedAt: new Date(),
        involvesAmazonInformation: true,
      })
    );
    await assert.rejects(() =>
      recordAmazonSecurityNotification(forgedCtx, {
        incidentId: "inc-1",
        notifiedAt: new Date(),
        sender: "owner@sellooms.com",
        method: "EMAIL",
        evidenceRef: "msg-1",
      })
    );
  });
});


test("sendResendEmail fails closed on missing config and returns messageId only on verified 2xx", async () => {
  const { sendResendEmail } = await import("../../../database/dist/index.js");

  const missing = await sendResendEmail(
    { to: "ops@sellooms.com", subject: "Test", text: "Body" },
    { apiKey: "", fromEmail: "" }
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.messageId, undefined);

  const serverErr = await sendResendEmail(
    { to: "ops@sellooms.com", subject: "Test", text: "Body" },
    {
      apiKey: "re_test_123",
      fromEmail: "security@sellooms.com",
      fetchImpl: async () => new Response("upstream error", { status: 500 }),
    }
  );
  assert.equal(serverErr.ok, false);

  const ok = await sendResendEmail(
    { to: "security@amazon.com", subject: "Incident", text: "Details" },
    {
      apiKey: "re_test_123",
      fromEmail: "security@sellooms.com",
      fetchImpl: async () =>
        new Response(JSON.stringify({ id: "msg_resend_001" }), { status: 200 }),
    }
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.messageId, "msg_resend_001");
});

test("authenticateSessionTenantContext enforces AAL2 MFA and password expiry unless opted out", async (t) => {
  const { authenticateSessionTenantContext } = await import(
    "../../../database/dist/server-auth.js"
  );
  const { ContextAuthorizationError } = await import("../../../database/dist/index.js");
  const {
    createActiveBusinessOwner,
    createSupabaseSessionCookies,
    withMockedAuthRuntime,
  } = await import("./helpers/batch1-auth-fixture.mjs");

  const owner = createActiveBusinessOwner();
  await withMockedAuthRuntime(t, { users: [owner] }, async () => {
    const aal1Cookies = createSupabaseSessionCookies(owner.authUserId, owner.email, {
      aal: "aal1",
    });
    await assert.rejects(
      () => authenticateSessionTenantContext({ cookies: aal1Cookies }),
      (err) => err instanceof ContextAuthorizationError && err.code === "MFA_REQUIRED"
    );

    const optedOut = await authenticateSessionTenantContext(
      { cookies: aal1Cookies },
      { allowUnverifiedMfa: true }
    );
    assert.equal(optedOut.workspace.id, owner.workspace.id);
  });
});

test("authenticateSessionPlatformAdminContext enforces AAL2 MFA unless opted out", async (t) => {
  const { authenticateSessionPlatformAdminContext } = await import(
    "../../../database/dist/server-auth.js"
  );
  const { ContextAuthorizationError } = await import("../../../database/dist/index.js");
  const {
    createActivePlatformAdmin,
    createSupabaseSessionCookies,
    withMockedAuthRuntime,
  } = await import("./helpers/batch1-auth-fixture.mjs");

  const admin = createActivePlatformAdmin();
  await withMockedAuthRuntime(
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
      const aal1Cookies = createSupabaseSessionCookies(admin.authUserId, admin.email, {
        aal: "aal1",
      });
      await assert.rejects(
        () => authenticateSessionPlatformAdminContext({ cookies: aal1Cookies }),
        (err) => err instanceof ContextAuthorizationError && err.code === "MFA_REQUIRED"
      );

      const optedOut = await authenticateSessionPlatformAdminContext(
        { cookies: aal1Cookies },
        { allowUnverifiedMfa: true }
      );
      assert.equal(optedOut.platformAdminContext.actorId, admin.id);
    }
  );
});

test("runScheduledAmazonIncidentEscalationCheck handles independent 20h reminder, retries, idempotency, and dead-letter", async () => {
  const { prisma, runScheduledAmazonIncidentEscalationCheck } = await import(
    "../../../database/dist/index.js"
  );

  const detectedAt = new Date("2026-12-12T00:00:00Z");
  const deadlineAt = new Date("2026-12-13T00:00:00Z");
  const initialNow = new Date("2026-12-12T01:00:00Z");
  const reminderNow = new Date("2026-12-12T20:30:00Z");

  let incRow = {
    id: "inc_1",
    incidentCode: "INC-2026-001",
    severity: "HIGH",
    status: "DETECTED",
    title: "Suspicious access",
    summary: "Test incident",
    detectedAt,
    timezone: "Asia/Kolkata",
    ownerId: "usr_admin_1",
    involvesAmazonInformation: true,
    amazonNotifyDeadlineAt: deadlineAt,
    amazonNotifiedAt: null,
    notificationStatus: "PENDING",
    notificationAttempts: 0,
    lastNotificationAttemptAt: null,
    lastNotificationError: null,
    operatorNotifiedAt: null,
    operatorAlertMessageId: null,
    escalationStatus: "PENDING",
    escalationAttempts: 0,
    lastEscalationAttemptAt: null,
    lastEscalationError: null,
    escalationNotifiedAt: null,
    escalationAlertMessageId: null,
  };

  const auditRows = [];
  const origFindMany = prisma.securityIncident.findMany;
  const origUpdate = prisma.securityIncident.update;
  const origAuditFindFirst = prisma.auditLog.findFirst;
  const origAuditCreate = prisma.auditLog.create;

  prisma.securityIncident.findMany = async () => (incRow.status === "CLOSED" ? [] : [{ ...incRow }]);
  prisma.securityIncident.update = async ({ data }) => {
    incRow = { ...incRow, ...data };
    return incRow;
  };
  prisma.auditLog.findFirst = async ({ where }) =>
    auditRows.find((r) => r.action === where.action && r.resourceId === where.resourceId) ?? null;
  prisma.auditLog.create = async ({ data }) => {
    auditRows.push(data);
    return data;
  };

  try {
    // 1. Missing Resend credentials fail safely (notificationStatus -> FAILED, not SENT)
    const missingCreds = await runScheduledAmazonIncidentEscalationCheck(initialNow, {
      apiKey: "",
      fromEmail: "",
      operatorEmail: "ops@sellooms.com",
    });
    assert.equal(missingCreds.failedCount, 1);
    assert.equal(incRow.notificationStatus, "FAILED");
    assert.equal(incRow.operatorNotifiedAt, null);

    // 2. Initial alert retry succeeds -> SENT
    const sentEmails = [];
    const okDeps = {
      apiKey: "re_test",
      fromEmail: "security@sellooms.com",
      operatorEmail: "ops@sellooms.com",
      fetchImpl: async (_url, init) => {
        sentEmails.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: `msg_${sentEmails.length}` }), { status: 200 });
      },
    };
    const initialOk = await runScheduledAmazonIncidentEscalationCheck(initialNow, okDeps);
    assert.equal(initialOk.deliveredCount, 1);
    assert.equal(incRow.notificationStatus, "SENT");
    assert.equal(incRow.operatorAlertMessageId, "msg_1");
    assert.equal(sentEmails.length, 1);

    // 3. Reminder at 20h fails once -> FAILED, then succeeds on retry -> SENT (independent of initial alert)
    const failEsc = await runScheduledAmazonIncidentEscalationCheck(reminderNow, {
      apiKey: "re_test",
      fromEmail: "security@sellooms.com",
      operatorEmail: "ops@sellooms.com",
      fetchImpl: async () => new Response("rate limited", { status: 429 }),
    });
    assert.equal(failEsc.failedCount, 1);
    assert.equal(incRow.escalationStatus, "FAILED");
    assert.equal(incRow.escalationAttempts, 1);
    assert.equal(incRow.escalationNotifiedAt, null);

    const retryEsc = await runScheduledAmazonIncidentEscalationCheck(reminderNow, okDeps);
    assert.equal(retryEsc.deliveredCount, 1);
    assert.equal(incRow.escalationStatus, "SENT");
    assert.equal(incRow.escalationAlertMessageId, "msg_2");
    assert.match(sentEmails[1].subject, /URGENT 24H ESCALATION/);

    // 4. Duplicate scheduler execution sends zero duplicate emails
    const dupRun = await runScheduledAmazonIncidentEscalationCheck(reminderNow, okDeps);
    assert.equal(dupRun.deliveredCount, 0);
    assert.equal(dupRun.escalatedCount, 0);
    assert.equal(sentEmails.length, 2);

    // 5. Dead-letter transition after 5 failed attempts
    incRow = {
      ...incRow,
      notificationStatus: "PENDING",
      notificationAttempts: 4,
      operatorNotifiedAt: null,
      operatorAlertMessageId: null,
    };
    const dlRun = await runScheduledAmazonIncidentEscalationCheck(initialNow, {
      apiKey: "re_test",
      fromEmail: "security@sellooms.com",
      operatorEmail: "ops@sellooms.com",
      fetchImpl: async () => new Response("server down", { status: 500 }),
    });
    assert.equal(dlRun.deadLetterCount, 1);
    assert.equal(incRow.notificationStatus, "DEAD_LETTER");
    assert.equal(incRow.notificationAttempts, 5);
  } finally {
    prisma.securityIncident.findMany = origFindMany;
    prisma.securityIncident.update = origUpdate;
    prisma.auditLog.findFirst = origAuditFindFirst;
    prisma.auditLog.create = origAuditCreate;
  }
});

test("dispatchAmazonSecurityNotification sends to security@amazon.com and records evidence only on 2xx", async (t) => {
  const { prisma, dispatchAmazonSecurityNotification, AMAZON_SECURITY_EMAIL } = await import(
    "../../../database/dist/index.js"
  );
  const { authenticateSessionPlatformAdminContext } = await import(
    "../../../database/dist/server-auth.js"
  );
  const {
    createActivePlatformAdmin,
    createSupabaseSessionCookies,
    withMockedAuthRuntime,
  } = await import("./helpers/batch1-auth-fixture.mjs");

  const admin = createActivePlatformAdmin();
  const cookies = createSupabaseSessionCookies(admin.authUserId, admin.email, { aal: "aal2" });
  const { platformAdminContext } = await withMockedAuthRuntime(
    t,
    {
      users: [admin],
      authResponse: {
        id: admin.authUserId,
        email: admin.email,
        last_sign_in_at: new Date().toISOString(),
      },
    },
    () => authenticateSessionPlatformAdminContext({ cookies })
  );

  const incident = {
    id: "inc_amz_1",
    incidentCode: "INC-AMZ-1",
    severity: "CRITICAL",
    status: "DETECTED",
    title: "Amazon token anomaly",
    summary: "Investigating token access",
    detectedAt: new Date("2026-12-12T00:00:00Z"),
    timezone: "Asia/Kolkata",
    ownerId: admin.id,
    involvesAmazonInformation: true,
    amazonNotifiedAt: null,
  };

  const origFindUnique = prisma.securityIncident.findUnique;
  const origTx = prisma.$transaction;
  let updatedData = null;

  prisma.securityIncident.findUnique = async () => incident;
  prisma.$transaction = async (fn) =>
    fn({
      securityIncident: {
        findUnique: async () => incident,
        update: async ({ data }) => {
          updatedData = data;
          return { ...incident, ...data };
        },
      },
      auditLog: {
        create: async ({ data }) => data,
      },
    });

  try {
    await assert.rejects(
      () =>
        dispatchAmazonSecurityNotification(
          platformAdminContext,
          { incidentId: incident.id },
          {
            apiKey: "re_test",
            fromEmail: "security@sellooms.com",
            fetchImpl: async () => new Response("error", { status: 502 }),
          }
        ),
      /Failed to deliver notification/
    );
    assert.equal(updatedData, null);

    let capturedTo = null;
    await dispatchAmazonSecurityNotification(
      platformAdminContext,
      { incidentId: incident.id },
      {
        apiKey: "re_test",
        fromEmail: "security@sellooms.com",
        fetchImpl: async (_url, init) => {
          capturedTo = JSON.parse(init.body).to;
          return new Response(JSON.stringify({ id: "msg_amz_confirmed" }), { status: 200 });
        },
      }
    );
    assert.deepEqual(capturedTo, [AMAZON_SECURITY_EMAIL]);
    assert.equal(updatedData.amazonNotifyRecipient, AMAZON_SECURITY_EMAIL);
    assert.equal(updatedData.amazonNotifyEvidenceRef, "msg_amz_confirmed");
  } finally {
    prisma.securityIncident.findUnique = origFindUnique;
    prisma.$transaction = origTx;
  }
});

test("extractClientIp logs production warning when TRUSTED_PROXY_STRATEGY is none", async (t) => {
  const { extractClientIp } = await import("../../../database/dist/index.js");
  const prevNodeEnv = process.env.NODE_ENV;
  const prevStrategy = process.env.TRUSTED_PROXY_STRATEGY;
  process.env.NODE_ENV = "production";
  delete process.env.TRUSTED_PROXY_STRATEGY;

  const warnings = [];
  t.mock.method(console, "warn", (msg) => warnings.push(String(msg)));

  try {
    const ip = extractClientIp(new Headers({ "x-forwarded-for": "1.2.3.4" }));
    assert.equal(ip, "unknown_source");
    assert.equal(warnings.some((w) => w.includes("TRUSTED_PROXY_STRATEGY")), true);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevStrategy === undefined) delete process.env.TRUSTED_PROXY_STRATEGY;
    else process.env.TRUSTED_PROXY_STRATEGY = prevStrategy;
  }
});

test("worker dispatcher supports SHIPMENT_SYNC without auto-enabling it in default config", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const dispatcherSrc = fs.readFileSync(
    path.resolve("apps/worker/src/dispatcher.ts"),
    "utf8"
  );
  const configSrc = fs.readFileSync(path.resolve("apps/worker/src/config.ts"), "utf8");

  assert.match(dispatcherSrc, /isSupportedShipmentSync/);
  assert.match(dispatcherSrc, /job\.jobType === "SHIPMENT_SYNC"/);
  assert.match(configSrc, /env\.WORKER_ENABLED_JOB_TYPES,\s*\[\s*"TOKEN_REFRESH"\s*\]/);
});

test("Batch 4 migration SQL fails closed on missing roles, includes worker inventory tables, avoids SET LOCAL/FORCE RLS, and isolates restricted tables", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const sql = fs.readFileSync(
    path.resolve(
      "packages/database/prisma/migrations/20261212150000_batch4_rls_and_runtime_roles/migration.sql"
    ),
    "utf8"
  );
  const runbook = fs.readFileSync(
    path.resolve("docs/amazon-approval/20_BATCH4_DB_ROLE_RUNBOOK.md"),
    "utf8"
  );

  const executableSql = sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  // 1. Missing runtime roles must fail closed via RAISE EXCEPTION
  assert.match(executableSql, /IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'oms_web_runtime'\)\s*THEN\s*RAISE EXCEPTION/);
  assert.match(executableSql, /IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'oms_worker_runtime'\)\s*THEN\s*RAISE EXCEPTION/);

  // 2. SecurityIncident RLS + API role lockdown + no SET LOCAL / FORCE RLS
  assert.match(executableSql, /ALTER TABLE "public"\."SecurityIncident" ENABLE ROW LEVEL SECURITY/);
  assert.match(
    executableSql,
    /REVOKE ALL ON TABLE "public"\."SecurityIncident" FROM anon, authenticated, PUBLIC/
  );
  assert.doesNotMatch(executableSql, /FORCE ROW LEVEL SECURITY/i);
  assert.doesNotMatch(executableSql, /SET LOCAL/i);

  // 3. Worker includes ORDER_SYNC inventory tables and excludes restricted tables
  const workerBlockMatch = executableSql.match(/worker_tables TEXT\[\] := ARRAY\[([\s\S]*?)\];/);
  assert.ok(workerBlockMatch, "worker_tables array must exist");
  const workerTables = workerBlockMatch[1];

  for (const requiredInv of [
    "InventoryBalance",
    "InventoryMovement",
    "InventoryReservation",
    "InventoryShortage",
  ]) {
    assert.equal(
      workerTables.includes(`'${requiredInv}'`),
      true,
      `worker_tables must include ${requiredInv} for ORDER_SYNC`
    );
  }

  for (const forbidden of [
    "BankPayout",
    "SettlementImportBatch",
    "FinancialTransaction",
    "QCEvidence",
    "SecurityIncident",
    "ProductCostHistory",
    "_prisma_migrations",
  ]) {
    assert.equal(
      workerTables.includes(`'${forbidden}'`),
      false,
      `worker_tables must not include ${forbidden}`
    );
  }

  // 4. Runbook role provisioning is idempotent (IF NOT EXISTS / ELSE ALTER ROLE) with NOBYPASSRLS
  assert.match(runbook, /CREATE ROLE oms_web_runtime LOGIN[\s\S]*NOBYPASSRLS/);
  assert.match(runbook, /ALTER ROLE oms_web_runtime WITH LOGIN[\s\S]*NOBYPASSRLS/);
  assert.match(runbook, /CREATE ROLE oms_worker_runtime LOGIN[\s\S]*NOBYPASSRLS/);
  assert.match(runbook, /ALTER ROLE oms_worker_runtime WITH LOGIN[\s\S]*NOBYPASSRLS/);
});
