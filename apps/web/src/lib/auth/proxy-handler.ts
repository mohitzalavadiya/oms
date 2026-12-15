import { prisma } from "@oms/database";
import { resolveAuthPageDestinationForUser } from "./redirect";

export interface AuthPageProxyDeps {
  findUserByAuthId: (authUserId: string) => Promise<{
    role: string;
    status: string;
    workspace: { id: string } | null;
  } | null>;
  logger?: Pick<Console, "error">;
}

/**
 * Resolves the destination path when an authenticated Supabase user visits
 * `/login`, `/register`, or `/forgot-password` via middleware/proxy.
 * Returns `null` on missing/suspended/incomplete DB records or lookup failure
 * so `/login` renders safely without triggering an auth redirect loop.
 */
export async function resolveAuthenticatedAuthPageRedirectTarget(
  authUserId: string,
  requestedRedirectTo?: string | null,
  deps?: Partial<AuthPageProxyDeps>
): Promise<string | null> {
  const findUserByAuthId =
    deps?.findUserByAuthId ??
    ((id: string) =>
      prisma.user.findUnique({
        where: { authUserId: id },
        select: {
          role: true,
          status: true,
          workspace: { select: { id: true } },
        },
      }));
  const logger = deps?.logger ?? console;

  try {
    const omsUser = await findUserByAuthId(authUserId);
    if (!omsUser) {
      return null;
    }

    return resolveAuthPageDestinationForUser(
      {
        role: omsUser.role,
        status: omsUser.status,
        workspaceId: omsUser.workspace?.id ?? null,
      },
      requestedRedirectTo
    );
  } catch (err) {
    logger.error(
      "[Proxy Auth Redirect Lookup Error]",
      err instanceof Error ? err.message : "Failed to resolve authenticated destination"
    );
    return null;
  }
}
