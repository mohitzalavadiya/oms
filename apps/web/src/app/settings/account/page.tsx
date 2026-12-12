import { requireAuth, requirePlatformAdmin, requireWorkspace } from "@/lib/auth/session";
import { toAdminShellContext, toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AccountSettingsClient } from "./AccountSettingsClient";

export const dynamic = "force-dynamic";

export default async function AccountSettingsPage() {
  const session = await requireAuth();

  if (session.user.role === "PLATFORM_ADMIN") {
    const adminSession = await requirePlatformAdmin();
    return (
      <AccountSettingsClient
        shellContext={toAdminShellContext(adminSession)}
        initialProfile={{
          fullName: adminSession.user.fullName,
          email: adminSession.user.email,
          mobileNumber: adminSession.user.mobileNumber ?? "",
          role: "PLATFORM_ADMIN",
        }}
      />
    );
  }

  const workspaceSession = await requireWorkspace();
  return (
    <AccountSettingsClient
      shellContext={toWorkspaceShellContext(workspaceSession)}
      initialProfile={{
        fullName: workspaceSession.user.fullName,
        email: workspaceSession.user.email,
        mobileNumber: workspaceSession.user.mobileNumber ?? "",
        role: "BUSINESS_OWNER",
      }}
    />
  );
}
