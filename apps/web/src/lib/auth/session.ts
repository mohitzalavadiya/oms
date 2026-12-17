import { isPasswordExpired } from "@oms/shared";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import {
  prisma,
  ContextAuthorizationError,
  type TenantContext,
  type PlatformAdminContext,
  type User,
  type Workspace,
} from "@oms/database";
import {
  authenticateSessionTenantContext,
  authenticateSessionPlatformAdminContext,
} from "@oms/database/server-auth";
import {
  verifyInactivityStamp,
  createSignedInactivityStamp,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
} from "./inactivity";

export interface UserSession {
  user: User & { workspace: Workspace | null };
  workspace: Workspace | null;
  supabaseUserId: string;
  email: string;
}

/**
 * Retrieves the currently authenticated Supabase identity, enforces the
 * 7-day inactivity policy, and resolves the OMS User and Workspace from PostgreSQL.
 */
export async function getCurrentSession(): Promise<UserSession | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user: authUser },
      error,
    } = await supabase.auth.getUser();

    if (error || !authUser || !authUser.email || authUser.email_confirmed_at === null) {
      return null;
    }

    const cookieStore = await cookies();
    const inactivityCookie = cookieStore.get(INACTIVITY_COOKIE_NAME)?.value;
    const fallbackTimestamp = authUser.last_sign_in_at
      ? new Date(authUser.last_sign_in_at).getTime()
      : undefined;

    const inactivityCheck = await verifyInactivityStamp(
      inactivityCookie,
      authUser.id,
      fallbackTimestamp
    );

    // If session is invalid or has exceeded the 7-day inactivity window, terminate it
    if (!inactivityCheck.valid || inactivityCheck.expired) {
      console.warn(`[Session Inactivity] Terminating invalid or inactive session for user ${authUser.id}.`);
      await supabase.auth.signOut({ scope: "local" });
      try {
        cookieStore.delete(INACTIVITY_COOKIE_NAME);
      } catch {
        // Ignored if in read-only render context
      }
      return null;
    }

    // Refresh the inactivity stamp ONLY if session is valid and throttled window has passed
    if (inactivityCheck.valid && inactivityCheck.needsRefresh) {
      try {
        const freshStamp = await createSignedInactivityStamp(authUser.id);
        cookieStore.set(INACTIVITY_COOKIE_NAME, freshStamp, INACTIVITY_COOKIE_OPTIONS);
      } catch {
        // Can be ignored in Server Components where setting cookies during render is deferred
      }
    }

    const omsUser = await prisma.user.findUnique({
      where: { authUserId: authUser.id },
      include: { workspace: true },
    });

    if (!omsUser) {
      return null;
    }

    return {
      user: omsUser,
      workspace: omsUser.workspace,
      supabaseUserId: authUser.id,
      email: authUser.email,
    };
  } catch (err) {
    console.error("[Session Error]", err);
    return null;
  }
}

/**
 * Server guard: Enforces authenticated session.
 * Redirects unauthenticated users to `/login`.
 * Rejects suspended accounts.
 */
export async function requireAuth(options?: {
  allowExpiredPassword?: boolean;
  allowUnverifiedMfa?: boolean;
}): Promise<UserSession> {
  const session = await getCurrentSession();

  if (!session) {
    redirect("/login");
  }

  if (session.user.status === "SUSPENDED") {
    redirect("/login?error=account_suspended");
  }

  if (!options?.allowExpiredPassword && isPasswordExpired(session.user.passwordChangedAt)) {
    redirect("/settings/account?passwordExpired=1");
  }

  if (!options?.allowUnverifiedMfa && process.env.OMS_ENFORCE_MFA !== "false") {
    const supabase = await createClient();
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (!data || data.currentLevel !== "aal2") {
      redirect("/settings/account?mfaRequired=1");
    }
  }

  return session;
}

/**
 * Server guard: Enforces active Business Owner workspace and mints a
 * runtime capability-verified `TenantContext`.
 * Rejects suspended users, non-BUSINESS_OWNER roles, incomplete provisioning,
 * and `workspace.ownerId !== user.id` ownership mismatches.
 */
export async function requireWorkspace(options?: {
  allowExpiredPassword?: boolean;
  allowUnverifiedMfa?: boolean;
}): Promise<
  UserSession & { workspace: Workspace; tenantContext: TenantContext }
> {
  const cookieStore = await cookies();

  try {
    const resolved = await authenticateSessionTenantContext(
      { cookies: cookieStore.getAll() },
      options
    );
    if (resolved.inactivityNeedsRefresh) {
      try {
        const freshStamp = await createSignedInactivityStamp(resolved.supabaseUserId);
        cookieStore.set(INACTIVITY_COOKIE_NAME, freshStamp, INACTIVITY_COOKIE_OPTIONS);
      } catch {
        // Ignored in Server Components where setting cookies during render is deferred
      }
    }
    return {
      user: resolved.user,
      workspace: resolved.workspace,
      supabaseUserId: resolved.supabaseUserId,
      email: resolved.email,
      tenantContext: resolved.tenantContext,
    };
  } catch (err) {
    if (err instanceof ContextAuthorizationError) {
      switch (err.code) {
        case "UNAUTHENTICATED_USER": {
          try {
            const supabase = await createClient();
            await supabase.auth.signOut({ scope: "local" });
            cookieStore.delete(INACTIVITY_COOKIE_NAME);
          } catch {
            // Ignored in read-only Server Component render contexts or test environments
          }
          redirect("/login");
        }
        case "ACCOUNT_SUSPENDED":
          redirect("/login?error=account_suspended");
        case "FORBIDDEN_ROLE":
          redirect("/admin?error=forbidden");
        case "WORKSPACE_NOT_PROVISIONED":
          redirect("/login?error=incomplete_provisioning");
        case "PASSWORD_EXPIRED":
          redirect("/settings/account?passwordExpired=1");
        case "MFA_REQUIRED":
          redirect("/mfa/challenge");
        case "WORKSPACE_OWNERSHIP_MISMATCH":
          throw err;
        default:
          throw err;
      }
    }
    throw err;
  }
}

/**
 * Server guard: Enforces Platform Admin authorization and mints a
 * runtime capability-verified `PlatformAdminContext`.
 * Strictly prohibits non-platform admins and prevents Platform Admin workspace ownership.
 */
export async function requirePlatformAdmin(options?: {
  allowExpiredPassword?: boolean;
  allowUnverifiedMfa?: boolean;
}): Promise<
  UserSession & { workspace: null; platformAdminContext: PlatformAdminContext }
> {
  const cookieStore = await cookies();

  try {
    const resolved = await authenticateSessionPlatformAdminContext(
      { cookies: cookieStore.getAll() },
      options
    );
    if (resolved.inactivityNeedsRefresh) {
      try {
        const freshStamp = await createSignedInactivityStamp(resolved.supabaseUserId);
        cookieStore.set(INACTIVITY_COOKIE_NAME, freshStamp, INACTIVITY_COOKIE_OPTIONS);
      } catch {
        // Ignored in Server Components where setting cookies during render is deferred
      }
    }
    return {
      user: resolved.user,
      workspace: null,
      supabaseUserId: resolved.supabaseUserId,
      email: resolved.email,
      platformAdminContext: resolved.platformAdminContext,
    };
  } catch (err) {
    if (err instanceof ContextAuthorizationError) {
      switch (err.code) {
        case "UNAUTHENTICATED_USER": {
          try {
            const supabase = await createClient();
            await supabase.auth.signOut({ scope: "local" });
            cookieStore.delete(INACTIVITY_COOKIE_NAME);
          } catch {
            // Ignored in read-only Server Component render contexts or test environments
          }
          redirect("/login");
        }
        case "ACCOUNT_SUSPENDED":
          redirect("/login?error=account_suspended");
        case "FORBIDDEN_ROLE":
          redirect("/?error=forbidden");
        case "PASSWORD_EXPIRED":
          redirect("/settings/account?passwordExpired=1");
        case "MFA_REQUIRED":
          redirect("/settings/account?mfaRequired=1");
        case "PLATFORM_ADMIN_WORKSPACE_FORBIDDEN":
          throw err;
        default:
          throw err;
      }
    }
    throw err;
  }
}
