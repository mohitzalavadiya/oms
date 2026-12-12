import { NextResponse } from "next/server";
import {
  cleanupExpiredRateLimits,
  runScheduledAmazonIncidentEscalationCheck,
  safeSecretCompare,
} from "@oms/database";

/**
 * Scheduled Cron Route: Cleanup Expired Authentication Rate Limits
 *
 * Designed for invocation by external cron systems (e.g., Vercel Cron, GitHub Actions,
 * AWS EventBridge, or Linux crontab) to prune expired rate limit records older than 24 hours.
 *
 * Security:
 * Requires CRON_SECRET configured in environment. The caller must provide either:
 * - Header `Authorization: Bearer <CRON_SECRET>`
 * - Header `x-cron-secret: <CRON_SECRET>`
 *
 * If CRON_SECRET is missing, empty, or incorrect, the request is strictly rejected.
 * Active cooldowns are NEVER deleted.
 */
export async function GET(request: Request) {
  return handleCleanup(request);
}

export async function POST(request: Request) {
  return handleCleanup(request);
}

async function handleCleanup(request: Request) {
  const cronSecret = process.env.CRON_SECRET;

  // Strict Fail-Secure: If CRON_SECRET is not configured, NO unauthenticated cleanup path exists
  if (!cronSecret || cronSecret.trim().length === 0) {
    console.error("[Cron Cleanup] Rejected request: CRON_SECRET is not configured.");
    return NextResponse.json(
      { error: "Unauthorized: Cron secret is not configured" },
      { status: 401 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const customHeader = request.headers.get("x-cron-secret");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

  const isBearerValid = safeSecretCompare(token, cronSecret);
  const isCustomHeaderValid = safeSecretCompare(customHeader, cronSecret);

  if (!isBearerValid && !isCustomHeaderValid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await cleanupExpiredRateLimits();
    const escalation = await runScheduledAmazonIncidentEscalationCheck().catch(() => ({
      escalatedCount: 0,
      incidentIds: [] as string[],
    }));
    return NextResponse.json({
      success: true,
      prunedCount: result.count,
      escalatedIncidents: escalation.escalatedCount,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    console.error("[Cron Cleanup Error]", err);
    // Return generic error message without disclosing internal database details
    return NextResponse.json({ error: "Failed to execute cleanup" }, { status: 500 });
  }
}
