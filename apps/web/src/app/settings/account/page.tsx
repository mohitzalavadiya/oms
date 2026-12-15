import { requireAuth, requirePlatformAdmin, requireWorkspace } from "@/lib/auth/session";
import { toAdminShellContext, toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { getMfaOverviewAction } from "@/actions/account";
import { AccountSettingsClient } from "./AccountSettingsClient";

export const dynamic = "force-dynamic";

interface AccountSettingsPageProps {
  searchParams?: Promise<{ mfaRequired?: string; passwordExpired?: string }>;
}

export default async function AccountSettingsPage({ searchParams }: AccountSettingsPageProps) {
  const [session, resolvedSearchParams] = await Promise.all([
    requireAuth({
      allowExpiredPassword: true,
      allowUnverifiedMfa: true,
    }),
    searchParams
      ? searchParams
      : Promise.resolve({} as { mfaRequired?: string; passwordExpired?: string }),
  ]);

  const mfaRequired = resolvedSearchParams.mfaRequired === "1";
  const passwordExpired = resolvedSearchParams.passwordExpired === "1";
  const mfaRes = await getMfaOverviewAction(session);
  const initialMfaOverview = mfaRes.ok && mfaRes.overview ? mfaRes.overview : null;

  if (session.user.role === "PLATFORM_ADMIN") {
    const adminSession = await requirePlatformAdmin({
      allowExpiredPassword: true,
      allowUnverifiedMfa: true,
    });
    return (
      <AccountSettingsClient
        shellContext={toAdminShellContext(adminSession)}
        initialProfile={{
          fullName: adminSession.user.fullName,
          email: adminSession.user.email,
          mobileNumber: adminSession.user.mobileNumber ?? "",
          role: "PLATFORM_ADMIN",
        }}
        initialMfaOverview={initialMfaOverview}
        mfaRequiredBanner={mfaRequired}
        passwordExpiredBanner={passwordExpired}
      />
    );
  }

  const workspaceSession = await requireWorkspace({
    allowExpiredPassword: true,
    allowUnverifiedMfa: true,
  });
  return (
    <AccountSettingsClient
      shellContext={toWorkspaceShellContext(workspaceSession)}
      initialProfile={{
        fullName: workspaceSession.user.fullName,
        email: workspaceSession.user.email,
        mobileNumber: workspaceSession.user.mobileNumber ?? "",
        role: "BUSINESS_OWNER",
      }}
      initialMfaOverview={initialMfaOverview}
      mfaRequiredBanner={mfaRequired}
      passwordExpiredBanner={passwordExpired}
    />
  );
}
