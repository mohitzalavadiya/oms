import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { prisma } from "@oms/database";

export const dynamic = "force-dynamic";

export default async function ImportBatchDetailPage({
  params,
}: {
  params: Promise<{ settlementImportBatchId: string }>;
}) {
  const { settlementImportBatchId } = await params;
  const { workspace } = await requireWorkspace();

  const batch = await prisma.settlementImportBatch.findUnique({
    where: {
      workspaceId_id: {
        workspaceId: workspace.id,
        id: settlementImportBatchId,
      },
    },
    include: {
      importProfile: true,
    },
  });

  if (!batch) {
    notFound();
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Import Batch: {batch.fileName}
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: {workspace.name} · Status: {batch.status}
          </p>
        </div>
        <Link
          href="/finance/imports"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Imports
        </Link>
      </div>

      <section className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Total Rows</p>
          <p className="mt-1 text-lg font-semibold">{batch.totalRows}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Imported</p>
          <p className="mt-1 text-lg font-semibold text-emerald-700">{batch.importedRows}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Exact Duplicates Skipped</p>
          <p className="mt-1 text-lg font-semibold">{batch.duplicateRows}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Quarantined Conflicts</p>
          <p className="mt-1 text-lg font-semibold text-amber-700">{batch.quarantinedRows}</p>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 text-sm space-y-2">
        <p>
          <span className="font-medium">Profile:</span> {batch.importProfile.profileName} v
          {batch.importProfile.version} ({batch.importProfile.fileFormat})
        </p>
        <p>
          <span className="font-medium">File SHA-256:</span>{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{batch.fileSha256}</code>
        </p>
        <p>
          <span className="font-medium">Created At:</span> {batch.createdAt.toISOString()}
        </p>
      </section>
    </main>
  );
}
