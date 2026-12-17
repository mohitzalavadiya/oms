import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  sanitizeInternalRedirectPath,
  extractPartialAccountProfileUpdate,
  extractPartialBusinessProfileUpdate,
  changePasswordSchema,
  strictChangePasswordSchema,
  validateStrictDto,
  registrationSchema,
  updateBusinessProfileSchema,
  buildSecurityHeaders,
  isNonLocalHttpsOrigin,
} from "../../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

function collectFiles(dir, predicate, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, predicate, results);
    } else if (predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

test("Pre-3.3 Hardening 1: Open-redirect sanitization blocks external, protocol-relative, backslash, and encoded payloads", () => {
  assert.strictEqual(sanitizeInternalRedirectPath("/"), "/");
  assert.strictEqual(sanitizeInternalRedirectPath("/orders"), "/orders");
  assert.strictEqual(
    sanitizeInternalRedirectPath("/orders/ord_1?status=PACKED#items"),
    "/orders/ord_1?status=PACKED#items"
  );
  assert.strictEqual(
    sanitizeInternalRedirectPath("/admin/businesses?status=SUSPENDED"),
    "/admin/businesses?status=SUSPENDED"
  );

  const maliciousInputs = [
    ".evil.com",
    "//evil.com",
    "///evil.com",
    "https://evil.com/phish",
    "http://evil.com",
    "/\\evil.com",
    "/%2f/evil.com",
    "/%5cevil.com",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "//user@evil.com",
    "https://user:pass@evil.com",
    "/orders\r\nSet-Cookie: evil=1",
    "",
    "   ",
    null,
    undefined,
    12345,
  ];

  for (const payload of maliciousInputs) {
    assert.strictEqual(
      sanitizeInternalRedirectPath(payload, "/"),
      "/",
      `Expected malicious redirect ${JSON.stringify(payload)} to collapse safely to "/"`
    );
  }
});

test("Pre-3.3 Hardening 2: Proxy, callback, login, and session boundaries enforce strict auth & role isolation", () => {
  const proxySrc = fs.readFileSync(path.join(WEB_SRC, "proxy.ts"), "utf8");
  assert.strictEqual(proxySrc.includes("isDevPreview"), false);
  assert.strictEqual(proxySrc.includes('get("preview")'), false);
  assert.ok(proxySrc.includes('pathname === "/"'), "proxy.ts must protect root '/'");
  assert.ok(proxySrc.includes('pathname === "/reset-password"'), "proxy.ts must protect '/reset-password'");
  assert.ok(proxySrc.includes("sanitizeInternalRedirectPath"));

  const callbackSrc = fs.readFileSync(path.join(WEB_SRC, "app/auth/callback/route.ts"), "utf8");
  assert.ok(callbackSrc.includes("sanitizeInternalRedirectPath"));
  assert.strictEqual(callbackSrc.includes("`${origin}${next}`"), false);

  const loginSrc = fs.readFileSync(path.join(WEB_SRC, "app/login/page.tsx"), "utf8");
  assert.ok(loginSrc.includes("sanitizeInternalRedirectPath"));
  assert.ok(loginSrc.includes("session_expired"));
  assert.ok(loginSrc.includes("auth_callback_failed"));

  const sessionSrc = fs.readFileSync(path.join(WEB_SRC, "lib/auth/session.ts"), "utf8");
  assert.ok(sessionSrc.includes('redirect("/admin?error=forbidden")'));
  assert.strictEqual(
    sessionSrc.slice(sessionSrc.indexOf("requireWorkspace"), sessionSrc.indexOf("requirePlatformAdmin")).includes('redirect("/?error=forbidden")'),
    false,
    "requireWorkspace must not loop FORBIDDEN_ROLE back to '/?error=forbidden'"
  );

  const inactivitySrc = fs.readFileSync(path.join(WEB_SRC, "lib/auth/inactivity.ts"), "utf8");
  assert.ok(inactivitySrc.includes("constantTimeEqualHex"));
  assert.strictEqual(inactivitySrc.includes("signature !== expectedSignature"), false);
});

test("Pre-3.3 Hardening 3: Every protected Next.js page.tsx enforces server-side route guard", () => {
  const appDir = path.join(WEB_SRC, "app");
  const pageFiles = collectFiles(appDir, (f) => path.basename(f) === "page.tsx");
  assert.ok(pageFiles.length >= 47, `Expected >=47 page.tsx routes, found ${pageFiles.length}`);

  const publicAuthRelPaths = new Set([
    "login/page.tsx",
    "register/page.tsx",
    "verify-email/page.tsx",
    "forgot-password/page.tsx",
    "reset-password/page.tsx",
  ]);

  for (const absPath of pageFiles) {
    const relPath = path.relative(appDir, absPath).replace(/\\/g, "/");
    const src = fs.readFileSync(absPath, "utf8");

    if (publicAuthRelPaths.has(relPath)) {
      continue;
    }

    assert.strictEqual(
      src.startsWith('"use client"'),
      false,
      `Protected route ${relPath} must be a guarded Server Component, not a raw "use client" page`
    );

    if (relPath.startsWith("admin/")) {
      assert.ok(
        src.includes("requirePlatformAdmin("),
        `Admin route ${relPath} must invoke requirePlatformAdmin()`
      );
    } else if (relPath === "settings/account/page.tsx") {
      assert.ok(
        src.includes("requireAuth(") &&
          src.includes("requirePlatformAdmin(") &&
          src.includes("requireWorkspace("),
        "settings/account/page.tsx must branch strictly between PLATFORM_ADMIN and BUSINESS_OWNER guards"
      );
    } else {
      assert.ok(
        src.includes("requireWorkspace("),
        `Business Owner route ${relPath} must invoke requireWorkspace()`
      );
    }
  }
});

test("Pre-3.3 Hardening 4: Partial settings updates preserve omitted fields and normalize cleared nullable/GSTIN values", async () => {
  // Omitted keys must be excluded from Prisma update payload
  const businessUpdate1 = await extractPartialBusinessProfileUpdate({
    name: "Narmada Looms",
    gstin: "",
  });
  assert.deepStrictEqual(businessUpdate1, {
    name: "Narmada Looms",
    gstin: null,
  });
  assert.strictEqual("legalName" in businessUpdate1, false);
  assert.strictEqual("timezone" in businessUpdate1, false);
  assert.strictEqual("currency" in businessUpdate1, false);
  assert.strictEqual("dateFormat" in businessUpdate1, false);
  assert.strictEqual("phone" in businessUpdate1, false);

  // Lowercase GSTIN normalizes to uppercase cleanly without forcing omitted name/defaults
  const businessUpdate2 = await extractPartialBusinessProfileUpdate({
    gstin: "24aaaca1234a1z5",
  });
  assert.deepStrictEqual(businessUpdate2, {
    gstin: "24AAACA1234A1Z5",
  });

  // Strict unknown fields and null/empty required fields are rejected
  await assert.rejects(
    () => extractPartialBusinessProfileUpdate({ name: "Ok", workspaceId: "ws_other" }),
    /Unexpected or unauthorized fields/
  );
  await assert.rejects(() => extractPartialBusinessProfileUpdate({ name: "" }));
  await assert.rejects(() => extractPartialBusinessProfileUpdate({ currency: "" }));
  await assert.rejects(() => extractPartialBusinessProfileUpdate({}));

  // Partial account profile updates preserve omitted fields
  const acct1 = await extractPartialAccountProfileUpdate({ fullName: "Asha Mehta" });
  assert.deepStrictEqual(acct1, { fullName: "Asha Mehta" });
  assert.strictEqual("mobileNumber" in acct1, false);

  const acct2 = await extractPartialAccountProfileUpdate({ mobileNumber: null });
  assert.deepStrictEqual(acct2, { mobileNumber: null });
  assert.strictEqual("fullName" in acct2, false);

  // Full registration/business schemas also normalize lowercase GSTIN cleanly
  assert.strictEqual(
    registrationSchema.cast({
      fullName: "Ravi Kumar",
      businessName: "Ravi Textiles",
      email: "ravi@example.com",
      mobileNumber: "9876543210",
      password: "StrongPassword@1",
      confirmPassword: "StrongPassword@1",
      gstin: "24aaaca1234a1z5",
    }).gstin,
    "24AAACA1234A1Z5"
  );
  assert.strictEqual(
    updateBusinessProfileSchema.cast({
      name: "Ravi Textiles",
      gstin: "24aaaca1234a1z5",
    }).gstin,
    "24AAACA1234A1Z5"
  );
});

test("Pre-3.3 Hardening 5: Password change schema & server action enforce verified currentPassword without leaking secrets", async () => {
  await assert.rejects(
    () =>
      changePasswordSchema.validate({
        currentPassword: "",
        newPassword: "StrongPassword@2",
        confirmPassword: "StrongPassword@2",
      }),
    /Current password is required/
  );

  await assert.rejects(
    () =>
      validateStrictDto(strictChangePasswordSchema, {
        currentPassword: "OldPassword@1",
        newPassword: "StrongPassword@2",
        confirmPassword: "StrongPassword@2",
        role: "PLATFORM_ADMIN",
      }),
    /Unexpected or unauthorized fields/
  );

  const accountActionsSrc = fs.readFileSync(path.join(WEB_SRC, "actions/account.ts"), "utf8");
  assert.ok(accountActionsSrc.includes("strictChangePasswordSchema"));
  assert.ok(accountActionsSrc.includes("signInWithPassword"));
  assert.ok(accountActionsSrc.includes('type: "PASSWORD_CHANGE"'));
  assert.strictEqual(accountActionsSrc.includes("console.error(\"[Password Change Error]\", err)"), false);

  const authActionsSrc = fs.readFileSync(path.join(WEB_SRC, "actions/auth.ts"), "utf8");
  assert.ok(authActionsSrc.includes('let clientIp = "unknown_source"'));
  assert.ok(authActionsSrc.includes('type: "REGISTER"'));
  assert.ok(authActionsSrc.includes('user?.role === "PLATFORM_ADMIN" ? "/admin" : "/"'));
  assert.strictEqual(authActionsSrc.includes("console.error(\"[Login Error]\", err)"), false);
  assert.strictEqual(authActionsSrc.includes("console.error(\"[Register Error]\", err)"), false);
});

test("Pre-3.3 Hardening 6: Rate-limit consolidation removed duplicate .mjs core and audit redacts secret arrays", () => {
  assert.strictEqual(
    fs.existsSync(path.join(REPO_ROOT, "packages/database/src/rate-limit-core.mjs")),
    false,
    "rate-limit-core.mjs must be deleted after consolidation onto rate-limit.ts"
  );

  const auditSrc = fs.readFileSync(path.join(REPO_ROOT, "packages/database/src/audit.ts"), "utf8");
  assert.ok(auditSrc.includes("Array.isArray(value)"));
  assert.ok(auditSrc.includes("normalizeKeyForRedaction"));

  const adminCliSrc = fs.readFileSync(
    path.join(REPO_ROOT, "packages/database/src/scripts/provision-platform-admin.ts"),
    "utf8"
  );
  assert.ok(
    adminCliSrc.indexOf("prisma.user.findFirst") < adminCliSrc.indexOf("updateUserById"),
    "Admin provisioning script must check PostgreSQL role/workspace constraints BEFORE mutating Supabase Auth"
  );
});

test("Pre-3.3 Hardening 7: HTTP security headers omit HSTS on localhost/dev and enforce HSTS + baseline headers on HTTPS prod", () => {
  assert.strictEqual(isNonLocalHttpsOrigin("https://app.oms.in"), true);
  assert.strictEqual(isNonLocalHttpsOrigin("http://localhost:3002"), false);
  assert.strictEqual(isNonLocalHttpsOrigin("https://localhost:3002"), false);
  assert.strictEqual(isNonLocalHttpsOrigin("https://127.0.0.1:3002"), false);

  const prodHttpsHeaders = Object.fromEntries(
    buildSecurityHeaders({ nodeEnv: "production", siteUrl: "https://app.oms.in" }).map((h) => [
      h.key,
      h.value,
    ])
  );
  assert.strictEqual(prodHttpsHeaders["X-Content-Type-Options"], "nosniff");
  assert.strictEqual(prodHttpsHeaders["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.strictEqual(prodHttpsHeaders["X-Frame-Options"], "DENY");
  assert.ok(prodHttpsHeaders["Permissions-Policy"].includes("camera=()"));
  assert.strictEqual(prodHttpsHeaders["X-DNS-Prefetch-Control"], "off");
  assert.strictEqual(prodHttpsHeaders["Cross-Origin-Opener-Policy"], "same-origin");
  assert.ok(prodHttpsHeaders["Content-Security-Policy"].includes("frame-ancestors 'none'"));
  assert.ok(prodHttpsHeaders["Content-Security-Policy"].includes("base-uri 'self'"));
  assert.ok(prodHttpsHeaders["Content-Security-Policy"].includes("object-src 'none'"));
  assert.strictEqual(
    prodHttpsHeaders["Strict-Transport-Security"],
    "max-age=31536000; includeSubDomains"
  );

  const localProdHeaders = Object.fromEntries(
    buildSecurityHeaders({ nodeEnv: "production", siteUrl: "http://localhost:3002" }).map((h) => [
      h.key,
      h.value,
    ])
  );
  assert.strictEqual("Strict-Transport-Security" in localProdHeaders, false);

  const nextConfigSrc = fs.readFileSync(path.join(REPO_ROOT, "apps/web/next.config.ts"), "utf8");
  assert.ok(nextConfigSrc.includes("poweredByHeader: false"));
  assert.ok(nextConfigSrc.includes("getAppSecurityHeaders"));
});

test("Pre-3.3 Hardening 8: Chrome, settings, admin navigation, filter controls, and focus CSS contain zero hardcoded identity or broken stubs", () => {
  const globalsCss = fs.readFileSync(path.join(WEB_SRC, "app/globals.css"), "utf8");
  assert.ok(globalsCss.includes("outline: 2px solid var(--ring);"));
  assert.strictEqual(/\*:focus-visible\s*\{\s*outline:\s*none;/m.test(globalsCss), false);

  const searchFilterSrc = fs.readFileSync(
    path.join(WEB_SRC, "components/shared/SearchFilterBar.tsx"),
    "utf8"
  );
  assert.ok(searchFilterSrc.includes('"AMAZON"'));
  assert.ok(searchFilterSrc.includes('"FLIPKART"'));
  assert.ok(searchFilterSrc.includes('"MEESHO"'));

  const shipmentsSrc = fs.readFileSync(
    path.join(WEB_SRC, "app/fulfilment/shipments/ShipmentsListClient.tsx"),
    "utf8"
  );
  assert.ok(shipmentsSrc.includes("/fulfilment/shipments/${item.id}"));
  assert.strictEqual(shipmentsSrc.includes("/fulfilment/shipments/${item.awbNumber}"), false);

  const allWebFiles = collectFiles(WEB_SRC, (f) => /\.(tsx|ts)$/.test(f));
  const forbiddenStrings = [
    "Surat Merchant Hub",
    "Mohit Patel",
    "ws_surat_01",
    "mohit@merchant.com",
    "1 Notice",
    "Enforced (RLS)",
    "Strict RLS Isolation",
    "P&amp;L Engine Active",
    "Back to Business App",
    "Seller App",
  ];
  for (const file of allWebFiles) {
    const content = fs.readFileSync(file, "utf8");
    for (const bad of forbiddenStrings) {
      assert.strictEqual(
        content.includes(bad),
        false,
        `Forbidden hardcoded/inaccurate string ${JSON.stringify(bad)} found in ${path.relative(REPO_ROOT, file)}`
      );
    }
  }

  const filterClients = [
    "app/fulfilment/shipments/ShipmentsListClient.tsx",
    "app/returns/ReturnsListClient.tsx",
    "app/returns/rto/RtoOverviewClient.tsx",
    "app/finance/settlements/SettlementsListClient.tsx",
    "app/finance/reconciliation/ReconciliationClient.tsx",
    "app/integrations/sync-history/SyncHistoryClient.tsx",
    "app/admin/businesses/AdminBusinessesClient.tsx",
    "app/admin/audit-logs/AdminAuditLogsClient.tsx",
  ];
  for (const rel of filterClients) {
    const content = fs.readFileSync(path.join(WEB_SRC, rel), "utf8");
    assert.ok(content.includes("selectedStatus={selectedStatus}"), `${rel} must pass selectedStatus`);
    assert.ok(content.includes("onStatusChange={setSelectedStatus}"), `${rel} must pass onStatusChange`);
    assert.strictEqual(content.includes('{ value: "all"'), false, `${rel} must not duplicate "all" status option`);
  }
});
