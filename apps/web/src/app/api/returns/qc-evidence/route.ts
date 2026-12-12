import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { uploadQcEvidence } from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { mapReturnsActionError } from "@/lib/returns/handlers";

export async function POST(request: Request) {
  try {
    const cookieStore = await cookies();
    const session = await authenticateSessionTenantContext({
      cookies: cookieStore.getAll(),
    });
    const formData = await request.formData();

    const returnInspectionId = String(formData.get("returnInspectionId") ?? "").trim();
    const captionRaw = formData.get("caption");
    const caption =
      typeof captionRaw === "string" && captionRaw.trim().length > 0 ? captionRaw.trim() : null;
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "").trim();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { ok: false, error: "Evidence file is required", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);

    const res = await uploadQcEvidence(
      session.tenantContext,
      {
        returnInspectionId,
        mimeType: file.type as "image/jpeg" | "image/png" | "image/webp" | "application/pdf",
        fileSizeBytes: bytes.byteLength,
        caption,
        idempotencyKey,
      },
      bytes
    );

    revalidatePath(`/returns/qc/${returnInspectionId}`);
    revalidatePath("/returns/qc");

    return NextResponse.json({ ok: true, data: res });
  } catch (err) {
    const mapped = mapReturnsActionError(err);
    const status = !mapped.ok ? (mapped.statusCode ?? 500) : 500;
    return NextResponse.json(mapped, { status });
  }
}
