import { createHash } from "node:crypto";
import {
  ContextAuthorizationError,
  DomainServiceError,
  type CommitMeeshoOrderImportResult,
  type MeeshoManualImportProfileRecord,
  type TenantContext,
  type commitMeeshoOrderImport,
  type ensureMeeshoManualImportProfile,
  type getMeeshoManualImportProfile,
} from "@oms/database";
import {
  CsvParseError,
  MEESHO_MANUAL_IMPORT_LIMITS,
  buildFormulaSafeCsv,
  ensureMeeshoManualImportProfileInputSchema,
  parseMeeshoCsv,
  previewMeeshoCsvImport,
  type EnsureMeeshoManualImportProfileInput,
  type MeeshoColumnMapping,
  type MeeshoImportOptions,
  type MeeshoImportRowError,
  type MeeshoNormalizedOrderPreview,
} from "@oms/shared";
import {
  PreviewTokenError,
  computeImportOptionsHash,
  mintMeeshoPreviewToken,
  verifyMeeshoPreviewToken,
} from "./meesho-preview-token";

export interface SerializedMeeshoManualProfile {
  accountId: string;
  workspaceId: string;
  channel: "MEESHO";
  displayName: string;
  externalSellerId: string;
  status: string;
  isActive: boolean;
  syncEnabled: boolean;
  importMode: "MANUAL_FILE";
  profileVersion: number;
  mappingProfile: MeeshoColumnMapping;
  importOptions: MeeshoImportOptions;
  updatedAt: string;
}

export interface MeeshoActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface MeeshoProfileHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: TenantContext }>;
  ensureMeeshoManualImportProfile: typeof ensureMeeshoManualImportProfile;
  revalidateMeeshoPaths: () => void;
}

export interface MeeshoImportApiDeps {
  authenticateApiWorkspace: () => Promise<{
    userId: string;
    workspaceId: string;
    tenantContext: TenantContext;
  }>;
  getMeeshoManualImportProfile: typeof getMeeshoManualImportProfile;
  commitMeeshoOrderImport: typeof commitMeeshoOrderImport;
}

export interface MeeshoPreviewResponseBody {
  previewToken: string;
  marketplaceAccountId: string;
  profileVersion: number;
  fileSha256: string;
  importOptionsHash: string;
  summary: {
    totalRows: number;
    validOrderCount: number;
    errorCount: number;
    deduplicatedRowCount: number;
  };
  validOrders: MeeshoNormalizedOrderPreview[];
  errors: MeeshoImportRowError[];
  errorCsv: string | null;
}

export interface MeeshoCommitResponseBody extends CommitMeeshoOrderImportResult {
  errorCsv: string | null;
}

const MAX_MULTIPART_BODY_BYTES =
  MEESHO_MANUAL_IMPORT_LIMITS.MAX_FILE_BYTES + 256 * 1024;

export function serializeMeeshoManualProfile(
  profile: MeeshoManualImportProfileRecord
): SerializedMeeshoManualProfile {
  return {
    accountId: profile.accountId,
    workspaceId: profile.workspaceId,
    channel: profile.channel,
    displayName: profile.displayName,
    externalSellerId: profile.externalSellerId,
    status: profile.status,
    isActive: profile.isActive,
    syncEnabled: profile.syncEnabled,
    importMode: profile.importMode,
    profileVersion: profile.profileVersion,
    mappingProfile: profile.mappingProfile,
    importOptions: profile.importOptions,
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export async function executeSaveMeeshoProfile(
  input: EnsureMeeshoManualImportProfileInput,
  deps: MeeshoProfileHandlerDeps
): Promise<MeeshoActionResult<SerializedMeeshoManualProfile>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await ensureMeeshoManualImportProfileInputSchema.validate(
      input,
      { abortEarly: false, stripUnknown: false }
    )) as EnsureMeeshoManualImportProfileInput;

    const res = await deps.ensureMeeshoManualImportProfile(
      session.tenantContext,
      dto
    );
    deps.revalidateMeeshoPaths();
    return {
      success: true,
      message: res.created
        ? "Meesho manual import profile created."
        : res.updated
          ? "Meesho mapping profile saved."
          : "Meesho manual import profile is up to date.",
      data: serializeMeeshoManualProfile(res.profile),
    };
  } catch (err: unknown) {
    if (err instanceof DomainServiceError) {
      return {
        success: false,
        error: err.message,
        code: err.reason ?? err.code,
      };
    }
    if (
      err &&
      typeof err === "object" &&
      "errors" in err &&
      Array.isArray((err as { errors: unknown[] }).errors) &&
      typeof (err as { errors: unknown[] }).errors[0] === "string"
    ) {
      return {
        success: false,
        error: (err as { errors: string[] }).errors[0],
        code: "VALIDATION_ERROR",
      };
    }
    return {
      success: false,
      error: "Failed to save Meesho manual import profile.",
      code: "INTERNAL_ERROR",
    };
  }
}

class HttpRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Streams request body up to `maxBytes` regardless of missing/understated Content-Length,
 * then parses multipart FormData safely.
 */
export async function readBoundedMultipartFormData(
  request: Request,
  maxBytes: number = MAX_MULTIPART_BODY_BYTES
): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new HttpRequestError(
      400,
      "INVALID_CONTENT_TYPE",
      "Expected multipart/form-data upload."
    );
  }

  if (!request.body) {
    throw new HttpRequestError(400, "EMPTY_BODY", "Upload body is required.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw new HttpRequestError(
          413,
          "PAYLOAD_TOO_LARGE",
          "Uploaded multipart payload exceeds the 5 MB limit."
        );
      }
      chunks.push(value);
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const boundedReq = new Request(request.url || "http://localhost/upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: combined,
    });
    return await boundedReq.formData();
  } catch {
    throw new HttpRequestError(
      400,
      "INVALID_MULTIPART_BODY",
      "Malformed multipart/form-data upload."
    );
  }
}

function buildErrorCsvIfNeeded(errors: readonly MeeshoImportRowError[]): string | null {
  if (errors.length === 0) return null;
  return buildFormulaSafeCsv(
    ["rowNumber", "externalOrderId", "externalLineKey", "code", "message"],
    errors.map((e) => [
      e.rowNumber,
      e.externalOrderId ?? "",
      e.externalLineKey ?? "",
      e.code,
      e.message,
    ])
  );
}

function toHttpErrorResponse(err: unknown): Response {
  if (err instanceof HttpRequestError) {
    return Response.json(
      { error: err.message, code: err.code },
      { status: err.status }
    );
  }
  if (err instanceof ContextAuthorizationError) {
    const status = err.code === "UNAUTHENTICATED_USER" ? 401 : 403;
    return Response.json(
      { error: err.message, code: err.code },
      { status }
    );
  }
  if (err instanceof CsvParseError) {
    const status = err.code === "FILE_TOO_LARGE" ? 413 : 400;
    return Response.json(
      { error: err.message, code: err.code },
      { status }
    );
  }
  if (err instanceof PreviewTokenError) {
    const status =
      err.code === "PREVIEW_SECRET_UNCONFIGURED"
        ? 500
        : err.code === "IMPORT_PREVIEW_MISMATCH" ||
            err.code === "PREVIEW_TOKEN_EXPIRED"
          ? 409
          : 403;
    return Response.json(
      { error: err.message, code: err.code },
      { status }
    );
  }
  if (err instanceof DomainServiceError) {
    const code = err.reason ?? err.code;
    const status = err.statusCode ?? 400;
    return Response.json({ error: err.message, code }, { status });
  }
  return Response.json(
    { error: "Unexpected error processing Meesho CSV import.", code: "INTERNAL_ERROR" },
    { status: 500 }
  );
}

async function extractCsvBytesFromForm(formData: FormData): Promise<Uint8Array> {
  const fileEntry = formData.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    throw new HttpRequestError(400, "MISSING_FILE", "CSV file is required.");
  }
  if (fileEntry.size > MEESHO_MANUAL_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new HttpRequestError(
      413,
      "FILE_TOO_LARGE",
      "CSV file exceeds the 5 MB limit."
    );
  }
  return new Uint8Array(await fileEntry.arrayBuffer());
}

export async function handleMeeshoPreviewRequest(
  request: Request,
  deps: MeeshoImportApiDeps
): Promise<Response> {
  try {
    // Authenticate and authorize BEFORE reading request body
    const session = await deps.authenticateApiWorkspace();
    const formData = await readBoundedMultipartFormData(request);
    const fileBytes = await extractCsvBytesFromForm(formData);

    const profile = await deps.getMeeshoManualImportProfile(
      session.tenantContext
    );
    if (!profile) {
      return Response.json(
        {
          error: "Configure and save a Meesho manual import profile before previewing CSV files.",
          code: "MEESHO_PROFILE_NOT_FOUND",
        },
        { status: 409 }
      );
    }
    if (!profile.isActive || profile.status !== "DISCONNECTED") {
      return Response.json(
        {
          error: "Meesho manual import profile is not active for file import.",
          code: "INVALID_MANUAL_IMPORT_ACCOUNT",
        },
        { status: 409 }
      );
    }

    const fileSha256 = createHash("sha256").update(fileBytes).digest("hex");
    const parsedCsv = parseMeeshoCsv(fileBytes);
    const preview = previewMeeshoCsvImport(
      parsedCsv,
      profile.mappingProfile,
      profile.importOptions
    );
    const importOptionsHash = computeImportOptionsHash(
      profile.mappingProfile,
      profile.importOptions
    );
    const { token: previewToken } = mintMeeshoPreviewToken({
      actorId: session.userId,
      workspaceId: session.workspaceId,
      marketplaceAccountId: profile.accountId,
      fileSha256,
      profileVersion: profile.profileVersion,
      importOptionsHash,
    });

    const body: MeeshoPreviewResponseBody = {
      previewToken,
      marketplaceAccountId: profile.accountId,
      profileVersion: profile.profileVersion,
      fileSha256,
      importOptionsHash,
      summary: {
        totalRows: preview.totalRows,
        validOrderCount: preview.validOrderCount,
        errorCount: preview.errorCount,
        deduplicatedRowCount: preview.deduplicatedRowCount,
      },
      validOrders: preview.validOrders,
      errors: preview.errors,
      errorCsv: buildErrorCsvIfNeeded(preview.errors),
    };

    return Response.json(body, { status: 200 });
  } catch (err: unknown) {
    return toHttpErrorResponse(err);
  }
}

export async function handleMeeshoCommitRequest(
  request: Request,
  deps: MeeshoImportApiDeps
): Promise<Response> {
  try {
    // Authenticate and authorize BEFORE reading request body
    const session = await deps.authenticateApiWorkspace();
    const formData = await readBoundedMultipartFormData(request);

    const previewToken = formData.get("previewToken");
    const marketplaceAccountId = formData.get("marketplaceAccountId");
    const rawProfileVersion = formData.get("profileVersion");

    if (typeof previewToken !== "string" || !previewToken.trim()) {
      throw new HttpRequestError(
        400,
        "MISSING_PREVIEW_TOKEN",
        "Signed previewToken is required for commit."
      );
    }
    if (typeof marketplaceAccountId !== "string" || !marketplaceAccountId.trim()) {
      throw new HttpRequestError(
        400,
        "MISSING_ACCOUNT_ID",
        "marketplaceAccountId is required for commit."
      );
    }
    const parsedVersion = Number(rawProfileVersion);
    if (!Number.isSafeInteger(parsedVersion) || parsedVersion < 1) {
      throw new HttpRequestError(
        400,
        "INVALID_PROFILE_VERSION",
        "Valid profileVersion is required for commit."
      );
    }

    const fileBytes = await extractCsvBytesFromForm(formData);
    const fileSha256 = createHash("sha256").update(fileBytes).digest("hex");

    const profile = await deps.getMeeshoManualImportProfile(
      session.tenantContext
    );
    if (!profile) {
      return Response.json(
        {
          error: "Meesho manual import profile not found.",
          code: "MEESHO_PROFILE_NOT_FOUND",
        },
        { status: 404 }
      );
    }
    if (
      profile.accountId !== marketplaceAccountId.trim() ||
      profile.profileVersion !== parsedVersion
    ) {
      return Response.json(
        {
          error:
            "Meesho mapping profile changed since preview. Please preview the CSV again before committing.",
          code: "IMPORT_PREVIEW_MISMATCH",
        },
        { status: 409 }
      );
    }

    const importOptionsHash = computeImportOptionsHash(
      profile.mappingProfile,
      profile.importOptions
    );

    verifyMeeshoPreviewToken({
      token: previewToken.trim(),
      actorId: session.userId,
      workspaceId: session.workspaceId,
      marketplaceAccountId: profile.accountId,
      fileSha256,
      profileVersion: profile.profileVersion,
      importOptionsHash,
    });

    // Re-parse and re-validate the uploaded file from scratch on the server
    const parsedCsv = parseMeeshoCsv(fileBytes);
    const preview = previewMeeshoCsvImport(
      parsedCsv,
      profile.mappingProfile,
      profile.importOptions
    );

    const commitResult = await deps.commitMeeshoOrderImport(
      session.tenantContext,
      {
        marketplaceAccountId: profile.accountId,
        expectedProfileVersion: profile.profileVersion,
        fileSha256,
        totalRows: preview.totalRows,
        preValidationErrorCount: preview.errorCount,
        orders: preview.validOrders,
      }
    );

    const responseBody: MeeshoCommitResponseBody = {
      ...commitResult,
      errorCsv: buildErrorCsvIfNeeded(preview.errors),
    };

    return Response.json(responseBody, { status: 200 });
  } catch (err: unknown) {
    return toHttpErrorResponse(err);
  }
}
