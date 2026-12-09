import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import {
  ContextAuthorizationError,
  DomainServiceError,
  IdempotencyConflictError,
  commitSettlementImport,
  previewSettlementImport,
  type TenantContext,
} from "@oms/database";
import {
  CsvParseError,
  FORBIDDEN_CLIENT_TENANT_FIELDS,
  SETTLEMENT_IMPORT_LIMITS,
  buildSettlementErrorCsv,
} from "@oms/shared";
import {
  SettlementPreviewTokenError,
  mintSettlementPreviewToken,
  verifySettlementPreviewToken,
} from "./settlement-preview-token";

export interface AuthenticatedSettlementWorkspace {
  userId: string;
  workspaceId: string;
  tenantContext: TenantContext;
}

export interface SettlementImportApiDeps {
  authenticateApiWorkspace: () => Promise<AuthenticatedSettlementWorkspace>;
  previewSettlementImport: typeof previewSettlementImport;
  commitSettlementImport: typeof commitSettlementImport;
}

export class SettlementImportHttpError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "SettlementImportHttpError";
    this.code = code;
    this.status = status;
  }
}

const MAX_MULTIPART_BODY_BYTES =
  SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES + 256 * 1024;

async function readBoundedMultipartFormData(request: Request): Promise<FormData> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_MULTIPART_BODY_BYTES) {
      throw new SettlementImportHttpError(
        "PAYLOAD_TOO_LARGE",
        "Request payload exceeds the maximum allowed upload size.",
        413
      );
    }
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new SettlementImportHttpError(
      "UNSUPPORTED_MEDIA_TYPE",
      "Expected multipart/form-data upload.",
      415
    );
  }

  const rawBuffer = await request.arrayBuffer();
  if (rawBuffer.byteLength > MAX_MULTIPART_BODY_BYTES) {
    throw new SettlementImportHttpError(
      "PAYLOAD_TOO_LARGE",
      "Request payload exceeds the maximum allowed upload size.",
      413
    );
  }

  const parsedResponse = new Response(rawBuffer, {
    headers: request.headers,
  });
  try {
    return await parsedResponse.formData();
  } catch {
    throw new SettlementImportHttpError(
      "INVALID_MULTIPART_FORM",
      "Unable to parse multipart/form-data request.",
      400
    );
  }
}

function assertNoForbiddenFormFields(formData: FormData): void {
  for (const field of FORBIDDEN_CLIENT_TENANT_FIELDS) {
    if (formData.has(field)) {
      throw new SettlementImportHttpError(
        "FORBIDDEN_TENANT_FIELD",
        `Client-supplied tenant field "${field}" is not permitted.`,
        400
      );
    }
  }
}

function requireNonEmptyFormString(formData: FormData, key: string): string {
  const value = formData.get(key);
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SettlementImportHttpError(
      "VALIDATION_ERROR",
      `Field "${key}" is required.`,
      400
    );
  }
  return value.trim();
}

async function requireUploadedFileBytes(
  formData: FormData
): Promise<{ file: File; bytes: Uint8Array }> {
  const entry = formData.get("file");
  if (!(entry instanceof File)) {
    throw new SettlementImportHttpError(
      "VALIDATION_ERROR",
      'Multipart field "file" is required.',
      400
    );
  }
  if (entry.size === 0) {
    throw new SettlementImportHttpError(
      "EMPTY_FILE",
      "Uploaded settlement file cannot be empty.",
      400
    );
  }
  if (entry.size > SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new SettlementImportHttpError(
      "FILE_TOO_LARGE",
      "Uploaded settlement file exceeds the 5 MB limit.",
      413
    );
  }
  const bytes = new Uint8Array(await entry.arrayBuffer());
  if (bytes.byteLength > SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new SettlementImportHttpError(
      "FILE_TOO_LARGE",
      "Uploaded settlement file exceeds the 5 MB limit.",
      413
    );
  }
  return { file: entry, bytes };
}

export function toSettlementImportErrorResponse(err: unknown): NextResponse {
  if (err instanceof SettlementImportHttpError) {
    return NextResponse.json(
      { error: err.code, message: err.message },
      { status: err.status }
    );
  }
  if (err instanceof SettlementPreviewTokenError) {
    return NextResponse.json(
      { error: err.code, message: err.message },
      { status: err.status }
    );
  }
  if (err instanceof CsvParseError) {
    return NextResponse.json(
      { error: err.code, message: err.message },
      { status: 400 }
    );
  }
  if (err instanceof ContextAuthorizationError) {
    const status = err.code === "UNAUTHENTICATED_USER" ? 401 : 403;
    return NextResponse.json(
      { error: err.code, message: err.message },
      { status }
    );
  }
  if (err instanceof IdempotencyConflictError) {
    return NextResponse.json(
      { error: "IDEMPOTENCY_CONFLICT", message: err.message },
      { status: 409 }
    );
  }
  if (err instanceof DomainServiceError) {
    return NextResponse.json(
      { error: err.reason ?? err.code, message: err.message },
      { status: err.statusCode }
    );
  }

  return NextResponse.json(
    {
      error: "INTERNAL_SERVER_ERROR",
      message: "Unexpected error processing settlement import request.",
    },
    { status: 500 }
  );
}

export async function handleSettlementPreviewRequest(
  request: Request,
  deps: SettlementImportApiDeps
): Promise<NextResponse> {
  try {
    const session = await deps.authenticateApiWorkspace();
    const formData = await readBoundedMultipartFormData(request);
    assertNoForbiddenFormFields(formData);

    const marketplaceAccountId = requireNonEmptyFormString(
      formData,
      "marketplaceAccountId"
    );
    const importProfileId = requireNonEmptyFormString(
      formData,
      "importProfileId"
    );
    const { bytes } = await requireUploadedFileBytes(formData);

    const result = await deps.previewSettlementImport(session.tenantContext, {
      marketplaceAccountId,
      importProfileId,
      fileBytes: bytes,
    });

    const previewToken = mintSettlementPreviewToken({
      actorId: session.userId,
      workspaceId: session.workspaceId,
      marketplaceAccountId,
      importProfileId,
      profileVersion: result.profile.version,
      profileConfigHash: result.profileConfigHash,
      fileSha256: result.fileSha256,
    });

    return NextResponse.json(
      {
        previewToken,
        marketplaceAccountId,
        importProfileId,
        profileVersion: result.profile.version,
        profileConfigHash: result.profileConfigHash,
        fileSha256: result.fileSha256,
        canCommit: result.preview.errors.length === 0,
        summary: result.preview.summary,
        batches: result.preview.batches,
        validRows: result.preview.validRows,
        exactDuplicates: result.preview.exactDuplicates,
        conflicts: result.preview.conflicts,
        errors: result.preview.errors,
        errorCsv: buildSettlementErrorCsv(result.preview.errors),
      },
      { status: 200 }
    );
  } catch (err) {
    return toSettlementImportErrorResponse(err);
  }
}

export async function handleSettlementCommitRequest(
  request: Request,
  deps: SettlementImportApiDeps
): Promise<NextResponse> {
  try {
    const session = await deps.authenticateApiWorkspace();
    const formData = await readBoundedMultipartFormData(request);
    assertNoForbiddenFormFields(formData);

    const marketplaceAccountId = requireNonEmptyFormString(
      formData,
      "marketplaceAccountId"
    );
    const importProfileId = requireNonEmptyFormString(
      formData,
      "importProfileId"
    );
    const previewToken = requireNonEmptyFormString(formData, "previewToken");
    const idempotencyKey = requireNonEmptyFormString(formData, "idempotencyKey");
    const { file, bytes } = await requireUploadedFileBytes(formData);

    const fileSha256 = createHash("sha256").update(bytes).digest("hex");

    verifySettlementPreviewToken(previewToken, {
      actorId: session.userId,
      workspaceId: session.workspaceId,
      marketplaceAccountId,
      importProfileId,
      fileSha256,
    });

    const result = await deps.commitSettlementImport(
      session.tenantContext,
      {
        marketplaceAccountId,
        importProfileId,
        expectedFileSha256: fileSha256,
        fileName: file.name || "settlement.csv",
        fileMimeType: file.type || "text/csv",
        idempotencyKey,
      },
      bytes
    );

    return NextResponse.json(
      {
        idempotent: result.idempotent,
        importBatch: result.importBatch,
        settlementBatches: result.settlementBatches,
        importedTransactionsCount: result.importedTransactionsCount,
        duplicateRowsCount: result.duplicateRowsCount,
        quarantinedConflictsCount: result.quarantinedConflictsCount,
      },
      { status: 200 }
    );
  } catch (err) {
    return toSettlementImportErrorResponse(err);
  }
}
