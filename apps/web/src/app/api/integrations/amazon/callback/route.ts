import { cookies } from "next/headers";
import { completeAmazonOAuthCallback } from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { handleAmazonOAuthCallbackRequest } from "@/lib/integrations/amazon-callback-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleAmazonOAuthCallbackRequest(request, {
    getCookies: async () => (await cookies()).getAll(),
    authenticateSessionTenantContext,
    completeAmazonOAuthCallback,
  });
}
