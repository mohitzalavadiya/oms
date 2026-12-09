import { cookies } from "next/headers";
import { commitSettlementImport, previewSettlementImport } from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { handleSettlementPreviewRequest } from "@/lib/finance/settlement-import-handlers";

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

export async function POST(request: Request) {
  return handleSettlementPreviewRequest(request, {
    authenticateApiWorkspace,
    previewSettlementImport,
    commitSettlementImport,
  });
}
