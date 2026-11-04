import { createClient } from "@supabase/supabase-js";
import { prisma } from "../client";
import { logAuditEvent } from "../audit";

/**
 * Platform Admin Provisioning Script
 *
 * Usage:
 *   ADMIN_EMAIL="admin@oms.local" \
 *   ADMIN_PASSWORD="YourStrongPassword123!" \
 *   ADMIN_NAME="Platform Administrator" \
 *   npx tsx src/scripts/provision-platform-admin.ts
 *
 * Prerequisites:
 *   - SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL
 *   - SUPABASE_SERVICE_ROLE_KEY (trusted server secret)
 *   - DATABASE_URL
 */
async function provisionPlatformAdmin() {
  // Disallow passing credentials via command-line arguments to prevent leakage in ps, history, and system logs
  if (process.argv.slice(2).length > 0) {
    console.error("❌ Security Violation: Passing administrator credentials or flags via command-line arguments is forbidden.");
    console.error("   Credentials in CLI arguments are exposed in process tables (ps), shell history, and process monitors.");
    console.error("   Provide credentials via protected environment variables instead:");
    console.error("     ADMIN_EMAIL (or PLATFORM_ADMIN_EMAIL)");
    console.error("     ADMIN_PASSWORD (or PLATFORM_ADMIN_PASSWORD)");
    console.error("     ADMIN_NAME (or PLATFORM_ADMIN_NAME)");
    process.exit(1);
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const adminEmail = (process.env.ADMIN_EMAIL || process.env.PLATFORM_ADMIN_EMAIL)?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || process.env.PLATFORM_ADMIN_PASSWORD;
  const adminName = (process.env.ADMIN_NAME || process.env.PLATFORM_ADMIN_NAME)?.trim() || "System Administrator";

  if (!supabaseUrl || !serviceRoleKey) {
    console.error("❌ Missing SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) or SUPABASE_SERVICE_ROLE_KEY environment variables.");
    process.exit(1);
  }

  if (!adminEmail || !adminPassword) {
    console.error("❌ Missing required ADMIN_EMAIL (or PLATFORM_ADMIN_EMAIL) or ADMIN_PASSWORD (or PLATFORM_ADMIN_PASSWORD) environment variables.");
    process.exit(1);
  }

  // Enforce password policy: at least 8 chars, uppercase, lowercase, number, special character
  const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;
  if (!PASSWORD_REGEX.test(adminPassword)) {
    console.error("❌ Security Violation: Admin password does not meet required complexity standards.");
    console.error("   Must be at least 8 characters, with uppercase, lowercase, digit, and special character.");
    process.exit(1);
  }

  console.log(`🔐 Initiating Platform Admin provisioning for: ${adminEmail}`);

  // 1. Initialize Supabase Admin Client using privileged service role
  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  // 2. Identify or create the Supabase Auth user
  let authUserId: string | null = null;

  try {
    const { data: usersData, error: listError } = await supabaseAdmin.auth.admin.listUsers();
    if (listError) {
      console.warn("⚠️ Could not list users, attempting direct lookup or creation:", listError.message);
    }

    const existingAuthUser = usersData?.users?.find((u) => u.email?.toLowerCase() === adminEmail);

    if (existingAuthUser) {
      authUserId = existingAuthUser.id;
      console.log(`ℹ️ Existing Supabase Auth identity located: ${authUserId}`);

      // Update password and metadata
      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(authUserId, {
        password: adminPassword,
        email_confirm: true,
        user_metadata: {
          fullName: adminName,
          role: "PLATFORM_ADMIN",
        },
      });

      if (updateError) {
        console.warn("⚠️ Warning: Failed to update auth metadata:", updateError.message);
      }
    } else {
      const { data: createData, error: createError } = await supabaseAdmin.auth.admin.createUser({
        email: adminEmail,
        password: adminPassword,
        email_confirm: true,
        user_metadata: {
          fullName: adminName,
          role: "PLATFORM_ADMIN",
        },
      });

      if (createError || !createData.user) {
        throw new Error(`Failed to create Supabase Auth user: ${createError?.message || "Unknown error"}`);
      }

      authUserId = createData.user.id;
      console.log(`✅ Supabase Auth identity created successfully: ${authUserId}`);
    }
  } catch (authErr) {
    console.error("❌ Supabase Auth provisioning failed:", authErr);
    process.exit(1);
  }

  // 3. Check for existing OMS user and protect against accidental promotion of Business Owners
  try {
    const existingDbUser = await prisma.user.findFirst({
      where: {
        OR: [
          ...(authUserId ? [{ authUserId }] : []),
          { email: adminEmail },
        ],
      },
      include: { workspace: true },
    });

    if (existingDbUser) {
      if (existingDbUser.role === "BUSINESS_OWNER" || existingDbUser.workspace !== null) {
        console.error(`❌ Security Violation: User "${adminEmail}" is an existing BUSINESS_OWNER with a workspace (ID: ${existingDbUser.workspace?.id}).`);
        console.error("   Promoting an existing Business Owner or workspace owner to Platform Admin is strictly forbidden.");
        console.error("   Platform Admin accounts cannot own a workspace or be converted from existing tenant accounts.");
        process.exit(1);
      }
    }

    // 4. Safe upsert: Update existing PLATFORM_ADMIN or create new PLATFORM_ADMIN (no workspace)
    const user = await prisma.user.upsert({
      where: { authUserId: authUserId! },
      update: {
        fullName: adminName,
        email: adminEmail,
        role: "PLATFORM_ADMIN",
        status: "ACTIVE",
      },
      create: {
        authUserId: authUserId!,
        fullName: adminName,
        email: adminEmail,
        role: "PLATFORM_ADMIN",
        status: "ACTIVE",
      },
    });

    // 5. Record audit log
    await logAuditEvent({
      actorId: user.id,
      action: "PLATFORM_ADMIN_PROVISIONED",
      resource: "User",
      resourceId: user.id,
      metadata: {
        email: adminEmail,
        authUserId,
        role: "PLATFORM_ADMIN",
      },
    });

    console.log(`🎉 Platform Admin provisioned successfully!`);
    console.log(`   - Internal User ID: ${user.id}`);
    console.log(`   - Auth User ID:     ${authUserId}`);
    console.log(`   - Role:             ${user.role}`);
    console.log(`   - Status:           ${user.status}`);
    console.log(`   - Workspace:        None (Strictly enforced: Platform Admin has no workspace)`);
  } catch (dbErr) {
    console.error("❌ Database user upsert failed:", dbErr);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  provisionPlatformAdmin().catch((err) => {
    console.error("Unhandled provisioning error:", err);
    process.exit(1);
  });
}

export { provisionPlatformAdmin };
