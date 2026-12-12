import { cookies } from "next/headers";
import {
  commitMeeshoOrderImport,
  getMeeshoManualImportProfile,
} from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import {
  handleMeeshoPreviewRequest,
  type MeeshoImportApiDeps,
} from "@/lib/integrations/meesho-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SERVER_API_DEPS: MeeshoImportApiDeps = {
  authenticateApiWorkspace: async () => {
    const cookieStore = await cookies();
    const resolved = await authenticateSessionTenantContext({
      cookies: cookieStore.getAll(),
    });
    return {
      userId: resolved.user.id,
      workspaceId: resolved.workspace.id,
      tenantContext: resolved.tenantContext,
    };
  },
  getMeeshoManualImportProfile,
  commitMeeshoOrderImport,
};

export async function POST(request: Request): Promise<Response> {
  return handleMeeshoPreviewRequest(request, SERVER_API_DEPS);
}
