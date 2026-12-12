import { cookies } from "next/headers";
import { attachBankPayoutEvidence } from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { handlePayoutEvidenceUploadRequest } from "@/lib/finance/payout-evidence-handlers";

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
  return handlePayoutEvidenceUploadRequest(request, {
    authenticateApiWorkspace,
    attachBankPayoutEvidence,
  });
}
