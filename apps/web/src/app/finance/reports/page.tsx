import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const EXPORT_KINDS = [
  {
    kind: "settlements",
    title: "Settlement Batch Summary (CSV)",
    description: "Gross credits, deductions, expected payable (INR), and reconciliation status.",
  },
  {
    kind: "transactions",
    title: "Financial Transaction Ledger (CSV)",
    description:
      "Posted/settled transactions with TCS/TDS separated as STATUTORY_TAX_CREDIT.",
  },
  {
    kind: "discrepancies",
    title: "Reconciliation Discrepancies (CSV)",
    description: "Open, resolved, written-off, and reopened discrepancies with variance in INR.",
  },
  {
    kind: "payouts",
    title: "Bank Payouts (CSV)",
    description: "Normalized UTRs, verification levels, and INR amounts received.",
  },
  {
    kind: "imports",
    title: "Settlement Import History (CSV)",
    description: "Imported, duplicate-skipped, and quarantined conflict row counts with SHA-256.",
  },
] as const;

export default async function FinanceReportsPage() {
  const { workspace } = await requireWorkspace();

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Finance Reports &amp; Exports</h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Formula-safe CSV exports (INR, integer-paise formatted)
          </p>
        </div>
        <Link
          href="/finance"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Finance
        </Link>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {EXPORT_KINDS.map((item) => (
          <div key={item.kind} className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="font-semibold text-slate-900">{item.title}</h2>
            <p className="mt-1 text-sm text-slate-600">{item.description}</p>
            <a
              href={`/api/finance/reports/export?kind=${item.kind}`}
              className="mt-4 inline-block rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Download CSV
            </a>
          </div>
        ))}
      </div>
    </main>
  );
}
