import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";
import { listSettlementImportProfiles, prisma } from "@oms/database";
import { ImportsClient } from "./ImportsClient";

export const dynamic = "force-dynamic";

export default async function FinanceImportsPage() {
  const { workspace, tenantContext } = await requireWorkspace();

  const [accounts, profiles, importBatches] = await Promise.all([
    prisma.marketplaceAccount.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { displayName: "asc" },
      select: { id: true, displayName: true, channel: true },
    }),
    listSettlementImportProfiles(tenantContext),
    prisma.settlementImportBatch.findMany({
      where: { workspaceId: workspace.id },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 50,
    }),
  ]);

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Settlement Import Profiles &amp; History
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Preview-verified CSV/XLSX imports
          </p>
        </div>
        <Link
          href="/finance"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Finance
        </Link>
      </div>

      <ImportsClient
        accounts={accounts}
        profiles={profiles.map((p) => ({
          id: p.id,
          marketplaceAccountId: p.marketplaceAccountId,
          profileName: p.profileName,
          version: p.version,
          fileFormat: p.fileFormat,
          status: p.status,
        }))}
        importBatches={importBatches.map((b) => ({
          id: b.id,
          fileName: b.fileName,
          status: b.status,
          totalRows: b.totalRows,
          importedRows: b.importedRows,
          duplicateRows: b.duplicateRows,
          quarantinedRows: b.quarantinedRows,
          createdAt: b.createdAt.toISOString(),
        }))}
      />
    </main>
  );
}
