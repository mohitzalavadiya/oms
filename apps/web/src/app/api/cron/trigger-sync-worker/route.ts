import { NextResponse } from "next/server";
import { handleCronSyncTriggerHttpRequest } from "@oms/database";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const result = await handleCronSyncTriggerHttpRequest(request);
  return NextResponse.json(result.body, {
    status: result.status,
    headers: result.headers,
  });
}

export async function POST(request: Request) {
  const result = await handleCronSyncTriggerHttpRequest(request);
  return NextResponse.json(result.body, {
    status: result.status,
    headers: result.headers,
  });
}
