import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { prisma } from "@oms/database";
import { DiscrepancyDetailClient } from "./DiscrepancyDetailClient";

export const dynamic = "force-dynamic";

export default async function DiscrepancyDetailPage({
  params,
}: {
  params: Promise<{ discrepancyId: string }>;
}) {
  const { discrepancyId } = await params;
  const { workspace } = await requireWorkspace();

  const disc = await prisma.reconciliationDiscrepancy.findUnique({
    where: {
      workspaceId_id: {
        workspaceId: workspace.id,
        id: discrepancyId,
      },
    },
  });

  if (!disc) {
    notFound();
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Discrepancy: {disc.category}
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Status: {disc.status} · Reopens: {disc.reopenCount}
          </p>
        </div>
        <Link
          href="/finance/discrepancies"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Discrepancies
        </Link>
      </div>

      <DiscrepancyDetailClient
        discrepancy={{
          id: disc.id,
          category: disc.category,
          status: disc.status,
          expectedAmount: disc.expectedAmount.toString(),
          actualAmount: disc.actualAmount.toString(),
          varianceAmount: disc.varianceAmount.toString(),
          settlementBatchId: disc.settlementBatchId,
          financialTransactionId: disc.financialTransactionId,
          orderId: disc.orderId,
          reopenCount: disc.reopenCount,
          resolutionNotes: disc.resolutionNotes ?? "",
        }}
      />
    </main>
  );
}
