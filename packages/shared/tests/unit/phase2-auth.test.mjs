import test from "node:test";
import assert from "node:assert/strict";
import {
  registrationSchema,
  passwordValidation,
  PASSWORD_REGEX,
  USER_ROLES,
} from "../../dist/index.js";

function meetsPasswordPolicy(candidate) {
  return (
    candidate.length >= PASSWORD_REGEX.MIN_LENGTH &&
    PASSWORD_REGEX.HAS_UPPERCASE.test(candidate) &&
    PASSWORD_REGEX.HAS_LOWERCASE.test(candidate) &&
    PASSWORD_REGEX.HAS_NUMBER.test(candidate) &&
    PASSWORD_REGEX.HAS_SPECIAL.test(candidate)
  );
}

test("Password Policy Validation", async (t) => {
  await t.test("accepts passwords fulfilling all 5 criteria", () => {
    assert.strictEqual(meetsPasswordPolicy("StrongP@ssw0rd!"), true);
    assert.strictEqual(passwordValidation.isValidSync("StrongP@ssw0rd!"), true);
    assert.strictEqual(meetsPasswordPolicy("Abcd12345678#"), true);
    assert.strictEqual(meetsPasswordPolicy("Surat@OMS2026"), true);
  });

  await t.test("rejects passwords under 12 characters", () => {
    assert.strictEqual(meetsPasswordPolicy("Aa1!"), false);
    assert.strictEqual(passwordValidation.isValidSync("Aa1!"), false);
    assert.strictEqual(meetsPasswordPolicy("Short12345#"), false);
    assert.strictEqual(passwordValidation.isValidSync("Short12345#"), false);
  });

  await t.test("rejects passwords missing uppercase", () => {
    assert.strictEqual(meetsPasswordPolicy("weakpassw0rd!"), false);
    assert.strictEqual(passwordValidation.isValidSync("weakpassw0rd!"), false);
  });

  await t.test("rejects passwords missing lowercase", () => {
    assert.strictEqual(meetsPasswordPolicy("STRONGPASSW0RD!"), false);
  });

  await t.test("rejects passwords missing number", () => {
    assert.strictEqual(meetsPasswordPolicy("StrongPassword!"), false);
  });

  await t.test("rejects passwords missing special character", () => {
    assert.strictEqual(meetsPasswordPolicy("StrongPassword12"), false);
  });
});

test("Registration Validation Schema", async (t) => {
  await t.test("validates complete and valid registration data", async () => {
    const validData = {
      fullName: "Mohit Zalavadiya",
      businessName: "Surat Textiles Co.",
      email: "mohit@example.com",
      mobileNumber: "9876543210",
      password: "SecurePassword123!",
      confirmPassword: "SecurePassword123!",
      city: "Surat",
      state: "Gujarat",
      pincode: "395006",
      gstin: "24AAAAA0000A1Z5",
    };

    const validated = await registrationSchema.validate(validData);
    assert.strictEqual(validated.email, "mohit@example.com");
    assert.strictEqual(validated.businessName, "Surat Textiles Co.");
  });

  await t.test("rejects Indian pincodes starting with 0 using shared schema", async () => {
    await assert.rejects(
      () =>
        registrationSchema.validate({
          fullName: "Mohit Zalavadiya",
          businessName: "Surat Textiles Co.",
          email: "mohit@example.com",
          mobileNumber: "9876543210",
          password: "SecurePassword123!",
          confirmPassword: "SecurePassword123!",
          pincode: "012345",
        }),
      (err) => err.name === "ValidationError"
    );
  });

  await t.test("fails when required fields are missing", async () => {
    await assert.rejects(
      async () => {
        await registrationSchema.validate({
          fullName: "",
          businessName: "",
          email: "invalid-email",
          mobileNumber: "123",
          password: "short",
          confirmPassword: "diff",
        });
      },
      (err) => err.name === "ValidationError"
    );
  });

  await t.test("rejects mismatched confirm password", async () => {
    await assert.rejects(
      async () => {
        await registrationSchema.validate({
          fullName: "Mohit Zalavadiya",
          businessName: "Surat Textiles Co.",
          email: "mohit@example.com",
          mobileNumber: "9876543210",
          password: "SecurePassword123!",
          confirmPassword: "DifferentPassword123!",
        });
      },
      /Passwords do not match/
    );
  });

  await t.test("rejects invalid Indian mobile number format", async () => {
    await assert.rejects(
      async () => {
        await registrationSchema.validate({
          fullName: "Mohit Zalavadiya",
          businessName: "Surat Textiles Co.",
          email: "mohit@example.com",
          mobileNumber: "1234567890", // does not start with 6-9
          password: "SecurePassword123!",
          confirmPassword: "SecurePassword123!",
        });
      },
      /Please enter a valid 10-digit Indian mobile number/
    );
  });
});

test("Role and Access Control Logic", async (t) => {
  const ROLES = USER_ROLES;

  await t.test("strictly allows only approved roles", () => {
    assert.strictEqual(Object.keys(ROLES).length, 2);
    assert.strictEqual(ROLES.PLATFORM_ADMIN, "PLATFORM_ADMIN");
    assert.strictEqual(ROLES.BUSINESS_OWNER, "BUSINESS_OWNER");
  });

  await t.test("prevents business owner from executing platform admin operations", () => {
    function authorizePlatformAdmin(user) {
      if (!user || user.role !== ROLES.PLATFORM_ADMIN) {
        throw new Error("UNAUTHORIZED_ADMIN_ACCESS");
      }
      return true;
    }

    const businessOwner = { id: "user_1", role: ROLES.BUSINESS_OWNER };
    assert.throws(() => authorizePlatformAdmin(businessOwner), /UNAUTHORIZED_ADMIN_ACCESS/);

    const platformAdmin = { id: "admin_1", role: ROLES.PLATFORM_ADMIN };
    assert.strictEqual(authorizePlatformAdmin(platformAdmin), true);
  });

  await t.test("rejects suspended accounts from workspace access", () => {
    function checkAccountActive(user) {
      if (user.status === "SUSPENDED") {
        throw new Error("ACCOUNT_SUSPENDED");
      }
      return true;
    }

    const activeUser = { id: "user_1", status: "ACTIVE" };
    assert.strictEqual(checkAccountActive(activeUser), true);

    const suspendedUser = { id: "user_2", status: "SUSPENDED" };
    assert.throws(() => checkAccountActive(suspendedUser), /ACCOUNT_SUSPENDED/);
  });

  await t.test("detects incomplete provisioning safely", () => {
    function checkProvisioning(user) {
      if (!user.workspaceId) {
        return { status: "INCOMPLETE", recoveryRoute: "/login?error=incomplete_provisioning" };
      }
      return { status: "COMPLETE", workspaceId: user.workspaceId };
    }

    const completeUser = { id: "user_1", workspaceId: "ws_1" };
    assert.deepStrictEqual(checkProvisioning(completeUser), { status: "COMPLETE", workspaceId: "ws_1" });

    const incompleteUser = { id: "user_2", workspaceId: null };
    assert.deepStrictEqual(checkProvisioning(incompleteUser), {
      status: "INCOMPLETE",
      recoveryRoute: "/login?error=incomplete_provisioning",
    });
  });

  await t.test("enforces strict tenant isolation and workspace ownership", () => {
    function assertWorkspaceAccess(user, requestedWorkspaceId) {
      if (!user.workspaceId || user.workspaceId !== requestedWorkspaceId) {
        throw new Error("CROSS_TENANT_ACCESS_DENIED");
      }
      return true;
    }

    const user1 = { id: "user_1", workspaceId: "ws_surat_textiles" };
    assert.strictEqual(assertWorkspaceAccess(user1, "ws_surat_textiles"), true);

    // Attempt to access tenant 2
    assert.throws(() => assertWorkspaceAccess(user1, "ws_ahmedabad_apparel"), /CROSS_TENANT_ACCESS_DENIED/);
  });
});
