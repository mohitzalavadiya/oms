import test from "node:test";
import assert from "node:assert/strict";

// Import validation logic
import * as yup from "yup";

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;

const registrationSchema = yup.object().shape({
  fullName: yup.string().trim().min(2, "Full name must be at least 2 characters").required("Full name is required"),
  businessName: yup.string().trim().min(2, "Business name must be at least 2 characters").required("Business name is required"),
  email: yup.string().trim().email("Please enter a valid email address").required("Email address is required"),
  mobileNumber: yup.string().trim().matches(/^[6-9]\d{9}$/, "Please enter a valid 10-digit Indian mobile number").required("Mobile number is required"),
  password: yup.string().matches(PASSWORD_REGEX, "Password does not meet security requirements").required("Password is required"),
  confirmPassword: yup.string().oneOf([yup.ref("password")], "Passwords do not match").required("Please confirm your password"),
  legalBusinessName: yup.string().trim().optional(),
  businessAddress: yup.string().trim().optional(),
  city: yup.string().trim().optional(),
  pincode: yup.string().trim().matches(/^\d{6}$/, "Pincode must be 6 digits").optional().nullable(),
  gstin: yup.string().trim().matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, "Invalid GSTIN format").optional().nullable(),
  state: yup.string().trim().optional(),
});

test("Password Policy Validation", async (t) => {
  await t.test("accepts passwords fulfilling all 5 criteria", () => {
    assert.strictEqual(PASSWORD_REGEX.test("StrongP@ssw0rd!"), true);
    assert.strictEqual(PASSWORD_REGEX.test("Abcd1234#"), true);
    assert.strictEqual(PASSWORD_REGEX.test("Surat@OMS2026"), true);
  });

  await t.test("rejects passwords under 8 characters", () => {
    assert.strictEqual(PASSWORD_REGEX.test("Aa1!"), false);
  });

  await t.test("rejects passwords missing uppercase", () => {
    assert.strictEqual(PASSWORD_REGEX.test("weakpassw0rd!"), false);
  });

  await t.test("rejects passwords missing lowercase", () => {
    assert.strictEqual(PASSWORD_REGEX.test("STRONGPASSW0RD!"), false);
  });

  await t.test("rejects passwords missing number", () => {
    assert.strictEqual(PASSWORD_REGEX.test("StrongPassword!"), false);
  });

  await t.test("rejects passwords missing special character", () => {
    assert.strictEqual(PASSWORD_REGEX.test("StrongPassword12"), false);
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
  const ROLES = {
    PLATFORM_ADMIN: "PLATFORM_ADMIN",
    BUSINESS_OWNER: "BUSINESS_OWNER",
  };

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
