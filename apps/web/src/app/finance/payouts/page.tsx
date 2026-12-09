import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";
import { listBankPayouts, listSettlementBatches, prisma } from "@oms/database";
import { PayoutsClient } from "./PayoutsClient";

export const dynamic = "force-dynamic";

export default async function FinancePayoutsPage() {
  const { workspace, tenantContext } = await requireWorkspace();

  const [accounts, payouts, batches] = await Promise.all([
    prisma.marketplaceAccount.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { displayName: "asc" },
      select: { id: true, displayName: true, channel: true },
    }),
    listBankPayouts(tenantContext),
    listSettlementBatches(tenantContext),
  ]);

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Bank Payouts &amp; Allocations</h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Independent bank verification is unavailable and fails
            closed (payouts remain SELLER_REPORTED or EVIDENCE_ATTACHED).
          </p>
        </div>
        <Link
          href="/finance"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Finance
        </Link>
      </div>

      <PayoutsClient
        accounts={accounts}
        payouts={payouts.map((p) => ({
          id: p.id,
          utrNumber: p.utrNumber,
          amountReceived: p.amountReceived.toString(),
          currency: p.currency,
          verificationLevel: p.verificationLevel,
          receivedAt: p.receivedAt.toISOString(),
        }))}
        positiveBatches={batches
          .filter((b) => Number(b.expectedPayableAmount.toString()) > 0)
          .map((b) => ({
            id: b.id,
            externalSettlementId: b.externalSettlementId,
            expectedPayableAmount: b.expectedPayableAmount.toString(),
            status: b.status,
          }))}
      />
    </main>
  );
}
