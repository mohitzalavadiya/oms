import { NextResponse } from "next/server";
import {
  ContextAuthorizationError,
  DomainServiceError,
  listBankPayouts,
  listReconciliationDiscrepancies,
  listSettlementBatches,
  prisma,
  type TenantContext,
} from "@oms/database";
import {
  FORBIDDEN_CLIENT_TENANT_FIELDS,
  buildFormulaSafeCsv,
} from "@oms/shared";

export type FinanceExportKind =
  | "settlements"
  | "transactions"
  | "discrepancies"
  | "payouts"
  | "imports";

export interface AuthenticatedFinanceWorkspace {
  userId: string;
  workspaceId: string;
  tenantContext: TenantContext;
}

export interface FinanceExportDeps {
  authenticateApiWorkspace: () => Promise<AuthenticatedFinanceWorkspace>;
}

const MAX_EXPORT_ROWS = 10_000;

export function formatDecimalToInrString(value: { toString(): string }): string {
  const num = Number(value.toString());
  if (!Number.isFinite(num)) return "0.00";
  return num.toFixed(2);
}

export function buildSettlementsExportCsv(
  rows: Awaited<ReturnType<typeof listSettlementBatches>>
): string {
  return buildFormulaSafeCsv(
    [
      "SettlementBatchId",
      "ExternalSettlementId",
      "MarketplaceAccountId",
      "Currency",
      "GrossCreditsINR",
      "TotalDeductionsINR",
      "ExpectedPayableINR",
      "Status",
      "SettlementDate",
    ],
    rows.map((r) => [
      r.id,
      r.externalSettlementId,
      r.marketplaceAccountId,
      r.currency,
      formatDecimalToInrString(r.grossCreditsAmount),
      formatDecimalToInrString(r.totalDeductionsAmount),
      formatDecimalToInrString(r.expectedPayableAmount),
      r.status,
      r.settlementDate.toISOString(),
    ])
  );
}

export function buildDiscrepanciesExportCsv(
  rows: Awaited<ReturnType<typeof listReconciliationDiscrepancies>>
): string {
  return buildFormulaSafeCsv(
    [
      "DiscrepancyId",
      "Category",
      "Status",
      "SettlementBatchId",
      "OrderId",
      "ExpectedINR",
      "ActualINR",
      "VarianceINR",
      "ReopenCount",
      "ResolutionNotes",
      "CreatedAt",
    ],
    rows.map((r) => [
      r.id,
      r.category,
      r.status,
      r.settlementBatchId ?? "",
      r.orderId ?? "",
      formatDecimalToInrString(r.expectedAmount),
      formatDecimalToInrString(r.actualAmount),
      formatDecimalToInrString(r.varianceAmount),
      String(r.reopenCount),
      r.resolutionNotes ?? "",
      r.createdAt.toISOString(),
    ])
  );
}

export function buildPayoutsExportCsv(
  rows: Awaited<ReturnType<typeof listBankPayouts>>
): string {
  return buildFormulaSafeCsv(
    [
      "BankPayoutId",
      "MarketplaceAccountId",
      "UTRNumber",
      "Currency",
      "AmountReceivedINR",
      "VerificationLevel",
      "ReceivedAt",
      "Notes",
    ],
    rows.map((r) => [
      r.id,
      r.marketplaceAccountId,
      r.utrNumber,
      r.currency,
      formatDecimalToInrString(r.amountReceived),
      r.verificationLevel,
      r.receivedAt.toISOString(),
      r.notes ?? "",
    ])
  );
}

export async function handleFinanceExportRequest(
  request: Request,
  deps: FinanceExportDeps
): Promise<NextResponse> {
  try {
    const session = await deps.authenticateApiWorkspace();
    const url = new URL(request.url);

    for (const field of FORBIDDEN_CLIENT_TENANT_FIELDS) {
      if (url.searchParams.has(field)) {
        return NextResponse.json(
          {
            error: "FORBIDDEN_TENANT_FIELD",
            message: `Client-supplied tenant parameter "${field}" is not permitted.`,
          },
          { status: 400 }
        );
      }
    }

    const kind = (url.searchParams.get("kind") ?? "settlements") as FinanceExportKind;
    const marketplaceAccountId =
      url.searchParams.get("marketplaceAccountId")?.trim() || undefined;

    let csv = "";
    const filename = `oms-finance-${kind}.csv`;

    if (kind === "settlements") {
      const rows = await listSettlementBatches(session.tenantContext, {
        marketplaceAccountId,
      });
      csv = buildSettlementsExportCsv(rows.slice(0, MAX_EXPORT_ROWS));
    } else if (kind === "discrepancies") {
      const rows = await listReconciliationDiscrepancies(session.tenantContext, {
        marketplaceAccountId,
      });
      csv = buildDiscrepanciesExportCsv(rows.slice(0, MAX_EXPORT_ROWS));
    } else if (kind === "payouts") {
      const rows = await listBankPayouts(session.tenantContext, {
        marketplaceAccountId,
      });
      csv = buildPayoutsExportCsv(rows.slice(0, MAX_EXPORT_ROWS));
    } else if (kind === "transactions") {
      const txs = await prisma.financialTransaction.findMany({
        where: {
          workspaceId: session.workspaceId,
          ...(marketplaceAccountId ? { marketplaceAccountId } : {}),
        },
        orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
        take: MAX_EXPORT_ROWS,
      });
      csv = buildFormulaSafeCsv(
        [
          "TransactionId",
          "SettlementBatchId",
          "ExternalTransactionId",
          "ExternalOrderId",
          "TransactionType",
          "AccountingNature",
          "Status",
          "MatchStatus",
          "Currency",
          "AmountINR",
          "OccurredAt",
        ],
        txs.map((t) => [
          t.id,
          t.settlementBatchId ?? "",
          t.externalTransactionId ?? "",
          t.externalOrderId ?? "",
          t.transactionType,
          t.transactionType === "TAX_WITHHOLDING_TCS" ||
          t.transactionType === "TAX_WITHHOLDING_TDS"
            ? "STATUTORY_TAX_CREDIT"
            : "SETTLEMENT_LEDGER",
          t.status,
          t.matchStatus,
          t.currency,
          formatDecimalToInrString(t.amount),
          t.occurredAt.toISOString(),
        ])
      );
    } else if (kind === "imports") {
      const imports = await prisma.settlementImportBatch.findMany({
        where: {
          workspaceId: session.workspaceId,
          ...(marketplaceAccountId ? { marketplaceAccountId } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: MAX_EXPORT_ROWS,
      });
      csv = buildFormulaSafeCsv(
        [
          "ImportBatchId",
          "MarketplaceAccountId",
          "ImportProfileId",
          "FileName",
          "FileSha256",
          "Status",
          "TotalRows",
          "ImportedRows",
          "DuplicateRows",
          "QuarantinedRows",
          "CreatedAt",
        ],
        imports.map((b) => [
          b.id,
          b.marketplaceAccountId,
          b.importProfileId,
          b.fileName,
          b.fileSha256,
          b.status,
          String(b.totalRows),
          String(b.importedRows),
          String(b.duplicateRows),
          String(b.quarantinedRows),
          b.createdAt.toISOString(),
        ])
      );
    } else {
      return NextResponse.json(
        { error: "INVALID_EXPORT_KIND", message: `Unsupported export kind "${kind}".` },
        { status: 400 }
      );
    }

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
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
      { error: "INTERNAL_SERVER_ERROR", message: "Unable to generate finance export." },
      { status: 500 }
    );
  }
}
