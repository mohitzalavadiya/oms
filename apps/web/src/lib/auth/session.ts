import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { prisma, type User, type Workspace } from "@oms/database";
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

    if (error || !authUser || !authUser.email) {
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
export async function requireAuth(): Promise<UserSession> {
  const session = await getCurrentSession();

  if (!session) {
    redirect("/login");
  }

  if (session.user.status === "SUSPENDED") {
    redirect("/login?error=account_suspended");
  }

  return session;
}

/**
 * Server guard: Enforces active Business Owner workspace.
 * Prevents users with missing workspaces from accessing operational modules.
 */
export async function requireWorkspace(): Promise<UserSession & { workspace: Workspace }> {
  const session = await requireAuth();

  if (!session.workspace) {
    redirect("/login?error=incomplete_provisioning");
  }

  return session as UserSession & { workspace: Workspace };
}

/**
 * Server guard: Enforces Platform Admin authorization.
 * Strictly prohibits non-platform admins from accessing internal platform tools.
 */
export async function requirePlatformAdmin(): Promise<UserSession> {
  const session = await requireAuth();

  if (session.user.role !== "PLATFORM_ADMIN") {
    redirect("/?error=forbidden");
  }

  return session;
}
