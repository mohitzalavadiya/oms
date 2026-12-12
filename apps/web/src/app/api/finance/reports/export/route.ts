import { cookies } from "next/headers";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { handleFinanceExportRequest } from "@/lib/finance/finance-export-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authenticateApiWorkspace() {
  const cookieStore = await cookies();
  const resolved = await authenticateSessionTenantContext({
    cookies: cookieStore.getAll(),
  });
  return {
    userId: resolved.user.id,
    workspaceId: resolved.workspace.id,
    tenantContext: resolved.tenantContext,
  };
}

export async function GET(request: Request) {
  return handleFinanceExportRequest(request, { authenticateApiWorkspace });
}
