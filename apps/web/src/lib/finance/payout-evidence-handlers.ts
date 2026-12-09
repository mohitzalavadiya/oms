import { NextResponse } from "next/server";
import {
  ContextAuthorizationError,
  DomainServiceError,
  attachBankPayoutEvidence,
  createDefaultSupabaseSettlementStorage,
  type TenantContext,
} from "@oms/database";
import {
  FORBIDDEN_CLIENT_TENANT_FIELDS,
  SETTLEMENT_IMPORT_LIMITS,
  SETTLEMENT_STORAGE_BUCKET,
} from "@oms/shared";

export interface AuthenticatedPayoutWorkspace {
  userId: string;
  workspaceId: string;
  tenantContext: TenantContext;
}

export interface PayoutEvidenceApiDeps {
  authenticateApiWorkspace: () => Promise<AuthenticatedPayoutWorkspace>;
  attachBankPayoutEvidence: typeof attachBankPayoutEvidence;
}

function sanitizeSafeFileName(rawName: string): string {
  const base = rawName.replaceAll("\\", "/").split("/").pop() ?? "evidence.pdf";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
  return cleaned || "evidence.pdf";
}

function isAllowedEvidenceSignature(bytes: Uint8Array, mime: string): boolean {
  if (bytes.byteLength < 4) return false;
  // PDF: %PDF-
  if (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return true;
  }
  // PNG: 89 50 4E 47
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  // CSV text
  if (mime === "text/csv" || mime === "application/csv") {
    return !bytes.includes(0x00);
  }
  return false;
}

export async function handlePayoutEvidenceUploadRequest(
  request: Request,
  deps: PayoutEvidenceApiDeps
): Promise<NextResponse> {
  try {
    const session = await deps.authenticateApiWorkspace();
    const formData = await request.formData();

    for (const field of FORBIDDEN_CLIENT_TENANT_FIELDS) {
      if (formData.has(field)) {
        return NextResponse.json(
          {
            error: "FORBIDDEN_TENANT_FIELD",
            message: `Client-supplied tenant field "${field}" is not permitted.`,
          },
          { status: 400 }
        );
      }
    }

    const bankPayoutId = String(formData.get("bankPayoutId") ?? "").trim();
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "").trim();
    const evidenceNotes = String(formData.get("evidenceNotes") ?? "").trim() || null;
    const file = formData.get("file");

    if (!bankPayoutId || !idempotencyKey || !(file instanceof File)) {
      return NextResponse.json(
        {
          error: "VALIDATION_ERROR",
          message: "bankPayoutId, idempotencyKey, and file are required.",
        },
        { status: 400 }
      );
    }

    if (file.size === 0 || file.size > SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES) {
      return NextResponse.json(
        {
          error: "INVALID_FILE_SIZE",
          message: "Evidence file must be between 1 byte and 5 MB.",
        },
        { status: 400 }
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = file.type || "application/octet-stream";
    if (!isAllowedEvidenceSignature(bytes, mime)) {
      return NextResponse.json(
        {
          error: "UNSUPPORTED_EVIDENCE_FORMAT",
          message: "Evidence must be a valid PDF, PNG, JPEG, or CSV file.",
        },
        { status: 400 }
      );
    }

    const storage = createDefaultSupabaseSettlementStorage();
    const safeName = sanitizeSafeFileName(file.name);
    const evidencePath = `${session.workspaceId}/payouts/${bankPayoutId}-${Date.now()}-${safeName}`;

    await storage.uploadObject({
      bucket: SETTLEMENT_STORAGE_BUCKET,
      path: evidencePath,
      bytes,
      contentType: mime,
    });

    try {
      const updated = await deps.attachBankPayoutEvidence(
        session.tenantContext,
        {
          bankPayoutId,
          evidenceBucket: SETTLEMENT_STORAGE_BUCKET,
          evidencePath,
          evidenceNotes,
          idempotencyKey,
        },
        storage
      );
      return NextResponse.json({ payout: updated }, { status: 200 });
    } catch (dbErr) {
      await storage
        .deleteObject({ bucket: SETTLEMENT_STORAGE_BUCKET, path: evidencePath })
        .catch(() => {});
      throw dbErr;
    }
  } catch (err) {
    if (err instanceof ContextAuthorizationError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.code === "UNAUTHENTICATED_USER" ? 401 : 403 }
      );
    }
    if (err instanceof DomainServiceError) {
      return NextResponse.json(
        { error: err.reason ?? err.code, message: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "INTERNAL_SERVER_ERROR", message: "Unable to upload payout evidence." },
      { status: 500 }
    );
  }
}
