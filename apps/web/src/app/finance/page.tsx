import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";
import {
  listBankPayouts,
  listReconciliationDiscrepancies,
  listSettlementBatches,
  prisma,
  toPaise,
  paiseToDecimal,
} from "@oms/database";

export const dynamic = "force-dynamic";

export default async function FinanceOverviewPage() {
  const { workspace, tenantContext } = await requireWorkspace();

  const [batches, payouts, discrepancies, taxTxs] = await Promise.all([
    listSettlementBatches(tenantContext),
    listBankPayouts(tenantContext),
    listReconciliationDiscrepancies(tenantContext),
    prisma.financialTransaction.findMany({
      where: {
        workspaceId: workspace.id,
        transactionType: { in: ["TAX_WITHHOLDING_TCS", "TAX_WITHHOLDING_TDS"] },
        status: { in: ["POSTED", "SETTLED"] },
      },
      select: { amount: true },
    }),
  ]);

  const grossCreditsPaise = batches.reduce((acc, b) => acc + toPaise(b.grossCreditsAmount), 0);
  const deductionsPaise = batches.reduce((acc, b) => acc + toPaise(b.totalDeductionsAmount), 0);
  const expectedPayablePaise = batches.reduce(
    (acc, b) => acc + toPaise(b.expectedPayableAmount),
    0
  );
  const payoutsReceivedPaise = payouts.reduce((acc, p) => acc + toPaise(p.amountReceived), 0);
  const taxWithholdingPaise = taxTxs.reduce((acc, t) => acc + Math.abs(toPaise(t.amount)), 0);
  const openDiscrepancies = discrepancies.filter((d) =>
    ["OPEN", "UNDER_REVIEW", "DISPUTED"].includes(d.status)
  ).length;

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Finance &amp; Reconciliation</h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Currency: INR (integer-paise ledger)
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/finance/imports"
            className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Import Settlements
          </Link>
          <Link
            href="/finance/payouts"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Bank Payouts
          </Link>
          <Link
            href="/finance/discrepancies"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Discrepancies ({openDiscrepancies})
          </Link>
          <Link
            href="/finance/reports"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            CSV Exports
          </Link>
        </div>
      </div>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Gross Credits</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">
            ₹{paiseToDecimal(grossCreditsPaise).toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Total Deductions</p>
          <p className="mt-1 text-xl font-semibold text-rose-700">
            ₹{paiseToDecimal(deductionsPaise).toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Expected Payable</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">
            ₹{paiseToDecimal(expectedPayablePaise).toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">
            Statutory Tax Credits (TCS/TDS)
          </p>
          <p className="mt-1 text-xl font-semibold text-indigo-700">
            ₹{paiseToDecimal(taxWithholdingPaise).toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Bank Payouts Recorded</p>
          <p className="mt-1 text-xl font-semibold text-emerald-700">
            ₹{paiseToDecimal(payoutsReceivedPaise).toFixed(2)}
          </p>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <Link
          href="/finance/settlements"
          className="rounded-lg border border-slate-200 bg-white p-5 hover:border-slate-400"
        >
          <h2 className="font-semibold text-slate-900">Settlement Batches ({batches.length})</h2>
          <p className="mt-1 text-sm text-slate-600">
            Inspect batch totals, financial transactions, and run order/refund reconciliation.
          </p>
        </Link>
        <Link
          href="/finance/payouts"
          className="rounded-lg border border-slate-200 bg-white p-5 hover:border-slate-400"
        >
          <h2 className="font-semibold text-slate-900">Bank Payouts ({payouts.length})</h2>
          <p className="mt-1 text-sm text-slate-600">
            Record UTRs, attach private Storage evidence, and allocate across positive batches.
          </p>
        </Link>
        <Link
          href="/finance/discrepancies"
          className="rounded-lg border border-slate-200 bg-white p-5 hover:border-slate-400"
        >
          <h2 className="font-semibold text-slate-900">
            Discrepancies ({openDiscrepancies} open / {discrepancies.length} total)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Review COD-unverified, unmatched order, refund mismatch, and duplicate conflicts.
          </p>
        </Link>
      </section>
    </main>
  );
}
