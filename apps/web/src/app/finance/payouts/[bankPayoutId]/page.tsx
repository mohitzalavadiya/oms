import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { DomainNotFoundError, getBankPayoutDetail } from "@oms/database";
import { PayoutDetailClient } from "./PayoutDetailClient";

export const dynamic = "force-dynamic";

export default async function BankPayoutDetailPage({
  params,
}: {
  params: Promise<{ bankPayoutId: string }>;
}) {
  const { bankPayoutId } = await params;
  const { workspace, tenantContext } = await requireWorkspace();

  let payout: Awaited<ReturnType<typeof getBankPayoutDetail>>;
  try {
    payout = await getBankPayoutDetail(tenantContext, bankPayoutId);
  } catch (err) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Bank Payout: {payout.utrNumber}
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Verification: {payout.verificationLevel} · Independent
            bank verification is unavailable and fails closed.
          </p>
        </div>
        <Link
          href="/finance/payouts"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Payouts
        </Link>
      </div>

      <PayoutDetailClient
        payout={{
          id: payout.id,
          utrNumber: payout.utrNumber,
          amountReceived: payout.amountReceived.toString(),
          currency: payout.currency,
          verificationLevel: payout.verificationLevel,
          evidenceBucket: payout.evidenceBucket,
          evidencePath: payout.evidencePath,
          receivedAt: payout.receivedAt.toISOString(),
        }}
        matches={payout.settlementMatches.map((m) => ({
          id: m.id,
          settlementBatchId: m.settlementBatchId,
          allocationSequence: m.allocationSequence,
          matchedAmount: m.matchedAmount.toString(),
          status: m.status,
          reversalReason: m.reversalReason ?? "",
          createdAt: m.createdAt.toISOString(),
        }))}
      />
    </main>
  );
}
