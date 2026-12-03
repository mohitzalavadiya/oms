export interface AppShellContextData {
  userId: string;
  userName: string;
  userEmail: string;
  userRole: "BUSINESS_OWNER" | "PLATFORM_ADMIN";
  workspaceId?: string | null;
  workspaceName?: string | null;
}

export function getInitials(name: string | null | undefined, fallback = "OM"): string {
  if (!name || typeof name !== "string") {
    return fallback;
  }
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) {
    return fallback;
  }
  return parts
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export function toWorkspaceShellContext(session: {
  user: { id: string; fullName: string; email: string; role: string };
  workspace: { id: string; name: string } | null;
}): AppShellContextData {
  return {
    userId: session.user.id,
    userName: session.user.fullName,
    userEmail: session.user.email,
    userRole: session.user.role === "PLATFORM_ADMIN" ? "PLATFORM_ADMIN" : "BUSINESS_OWNER",
    workspaceId: session.workspace?.id ?? null,
    workspaceName: session.workspace?.name ?? null,
  };
}

export function toAdminShellContext(session: {
  user: { id: string; fullName: string; email: string; role: string };
}): AppShellContextData {
  return {
    userId: session.user.id,
    userName: session.user.fullName,
    userEmail: session.user.email,
    userRole: "PLATFORM_ADMIN",
    workspaceId: null,
    workspaceName: null,
  };
}
