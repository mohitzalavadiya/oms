import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  requestEasyShipDocuments,
  streamEasyShipDocumentForSeller,
  type EasyShipDocumentType,
} from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const cookieStore = await cookies();
    const auth = await authenticateSessionTenantContext({ cookies: cookieStore.getAll() });
    if (!auth.tenantContext) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = new URL(request.url);
    const documentId = url.searchParams.get("documentId")?.trim() ?? "";
    if (!documentId) {
      return NextResponse.json({ error: "documentId is required." }, { status: 400 });
    }

    const { bytes, filename, contentType } = await streamEasyShipDocumentForSeller(
      auth.tenantContext,
      documentId
    );
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const status =
      typeof (err as { statusCode?: unknown })?.statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : 400;
    const message = err instanceof Error ? err.message : "Unable to download Easy Ship document.";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(request: Request) {
  try {
    const cookieStore = await cookies();
    const auth = await authenticateSessionTenantContext({ cookies: cookieStore.getAll() });
    if (!auth.tenantContext) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = (await request.json()) as {
      scheduleId?: string;
      documentType?: EasyShipDocumentType;
      idempotencyKey?: string;
    };
    if (!body.scheduleId || !body.documentType || !body.idempotencyKey) {
      return NextResponse.json(
        { error: "scheduleId, documentType, and idempotencyKey are required." },
        { status: 400 }
      );
    }

    const result = await requestEasyShipDocuments(auth.tenantContext, {
      scheduleId: body.scheduleId,
      documentType: body.documentType,
      idempotencyKey: body.idempotencyKey,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const status =
      typeof (err as { statusCode?: unknown })?.statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : 400;
    const message = err instanceof Error ? err.message : "Unable to request Easy Ship documents.";
    return NextResponse.json({ error: message }, { status });
  }
}
