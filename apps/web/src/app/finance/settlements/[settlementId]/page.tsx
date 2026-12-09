import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { DomainNotFoundError, getSettlementBatchDetail } from "@oms/database";
import { SettlementDetailClient } from "./SettlementDetailClient";

export const dynamic = "force-dynamic";

export default async function SettlementDetailPage({
  params,
}: {
  params: Promise<{ settlementId: string }>;
}) {
  const { settlementId } = await params;
  const { workspace, tenantContext } = await requireWorkspace();

  let batch: Awaited<ReturnType<typeof getSettlementBatchDetail>>;
  try {
    batch = await getSettlementBatchDetail(tenantContext, settlementId);
  } catch (err) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Settlement Batch: {batch.externalSettlementId}
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Status: {batch.status} · Currency: {batch.currency}
          </p>
        </div>
        <Link
          href="/finance/settlements"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Settlements
        </Link>
      </div>

      <SettlementDetailClient
        batch={{
          id: batch.id,
          marketplaceAccountId: batch.marketplaceAccountId,
          grossCreditsAmount: batch.grossCreditsAmount.toString(),
          totalDeductionsAmount: batch.totalDeductionsAmount.toString(),
          expectedPayableAmount: batch.expectedPayableAmount.toString(),
          status: batch.status,
          settlementDate: batch.settlementDate.toISOString(),
        }}
        transactions={batch.transactions.map((t) => ({
          id: t.id,
          transactionType: t.transactionType,
          amount: t.amount.toString(),
          status: t.status,
          matchStatus: t.matchStatus,
          externalTransactionId: t.externalTransactionId ?? "",
          externalOrderId: t.externalOrderId ?? "",
          reversedTransactionId: t.reversedTransactionId,
          occurredAt: t.occurredAt.toISOString(),
        }))}
        discrepanciesCount={batch.discrepancies.length}
      />
    </main>
  );
}
