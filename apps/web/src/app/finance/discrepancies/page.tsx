import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";
import { listReconciliationDiscrepancies } from "@oms/database";
import { DiscrepanciesClient } from "./DiscrepanciesClient";

export const dynamic = "force-dynamic";

export default async function FinanceDiscrepanciesPage() {
  const { workspace, tenantContext } = await requireWorkspace();
  const discrepancies = await listReconciliationDiscrepancies(tenantContext);

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Reconciliation Discrepancies
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Audited resolution &amp; reopening
          </p>
        </div>
        <Link
          href="/finance"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Finance
        </Link>
      </div>

      <DiscrepanciesClient
        discrepancies={discrepancies.map((d) => ({
          id: d.id,
          category: d.category,
          status: d.status,
          expectedAmount: d.expectedAmount.toString(),
          actualAmount: d.actualAmount.toString(),
          varianceAmount: d.varianceAmount.toString(),
          reopenCount: d.reopenCount,
          resolutionNotes: d.resolutionNotes ?? "",
        }))}
      />
    </main>
  );
}
