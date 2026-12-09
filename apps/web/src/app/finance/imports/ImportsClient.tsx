"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  archiveSettlementProfileAction,
  createSettlementProfileAction,
} from "@/actions/finance";

interface AccountOption {
  id: string;
  displayName: string;
  channel: string;
}

interface ProfileRow {
  id: string;
  marketplaceAccountId: string;
  profileName: string;
  version: number;
  fileFormat: string;
  status: string;
}

interface ImportBatchRow {
  id: string;
  fileName: string;
  status: string;
  totalRows: number;
  importedRows: number;
  duplicateRows: number;
  quarantinedRows: number;
  createdAt: string;
}

export function ImportsClient({
  accounts,
  profiles,
  importBatches,
}: {
  accounts: AccountOption[];
  profiles: ProfileRow[];
  importBatches: ImportBatchRow[];
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [profileId, setProfileId] = useState(
    profiles.find((p) => p.status === "ACTIVE")?.id ?? ""
  );
  const [file, setFile] = useState<File | null>(null);
  const [newProfileName, setNewProfileName] = useState("");
  const [newFileFormat, setNewFileFormat] = useState<"CSV" | "XLSX">("CSV");
  const [colSettlementId, setColSettlementId] = useState("settlement_id");
  const [colSettlementDate, setColSettlementDate] = useState("settlement_date");
  const [colTxType, setColTxType] = useState("tx_type");
  const [colAmount, setColAmount] = useState("amount_inr");
  const [colOccurredAt, setColOccurredAt] = useState("tx_date");
  const [colTxId, setColTxId] = useState("tx_id");
  const [colOrderId, setColOrderId] = useState("order_ref");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<{
    previewToken: string;
    canCommit: boolean;
    summary: {
      totalRows: number;
      validNewCount: number;
      exactDuplicateCount: number;
      conflictCount: number;
      errorCount: number;
    };
    errorCsv: string;
  } | null>(null);

  async function handlePreview(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !accountId || !profileId) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.set("marketplaceAccountId", accountId);
      fd.set("importProfileId", profileId);
      fd.set("file", file);
      const res = await fetch("/api/finance/settlements/import/preview", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "Preview failed");
        setPreviewData(null);
      } else {
        setPreviewData(json);
      }
    } catch {
      setError("Network error during preview");
    } finally {
      setPending(false);
    }
  }

  async function handleCommit() {
    if (!file || !previewData?.previewToken || !previewData.canCommit) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.set("marketplaceAccountId", accountId);
      fd.set("importProfileId", profileId);
      fd.set("previewToken", previewData.previewToken);
      fd.set("idempotencyKey", crypto.randomUUID());
      fd.set("file", file);
      const res = await fetch("/api/finance/settlements/import/commit", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "Commit failed");
      } else {
        setMessage(
          `Imported ${json.importedTransactionsCount} transactions (${json.duplicateRowsCount} exact duplicates skipped, ${json.quarantinedConflictsCount} conflicts quarantined).`
        );
        setPreviewData(null);
        router.refresh();
      }
    } catch {
      setError("Network error during commit");
    } finally {
      setPending(false);
    }
  }

  async function handleCreateProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!accountId || !newProfileName.trim()) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      await createSettlementProfileAction({
        marketplaceAccountId: accountId,
        profileName: newProfileName.trim(),
        fileFormat: newFileFormat,
        columnMapping: {
          externalSettlementId: colSettlementId.trim(),
          settlementDate: colSettlementDate.trim(),
          transactionType: colTxType.trim(),
          amount: colAmount.trim(),
          occurredAt: colOccurredAt.trim(),
          externalTransactionId: colTxId.trim() || null,
          externalOrderId: colOrderId.trim() || null,
        },
        transactionTypeMapping: {
          SALE: "ORDER_SALE",
          COMMISSION: "COMMISSION",
          REFUND: "REFUND_DEDUCTION",
          TCS: "TAX_WITHHOLDING_TCS",
          TDS: "TAX_WITHHOLDING_TDS",
        },
        signConvention: { mode: "SIGNED_AMOUNT" },
        requiredFields: {
          requireExternalTransactionId: false,
          requireExternalOrderIdForOrderTypes: false,
          dateFormatMode: "AUTO_IST",
        },
        archivePrevious: true,
        idempotencyKey: crypto.randomUUID(),
      });
      setNewProfileName("");
      setMessage("Settlement import profile version created.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profile creation failed");
    } finally {
      setPending(false);
    }
  }

  async function handleArchiveProfile(id: string) {
    setPending(true);
    setError(null);
    try {
      await archiveSettlementProfileAction({
        profileId: id,
        idempotencyKey: crypto.randomUUID(),
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Archive failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-8">
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Upload &amp; Preview Settlement Report (CSV / XLSX)
        </h2>
        <form onSubmit={handlePreview} className="mt-4 grid gap-4 md:grid-cols-3">
          <div>
            <label className="block text-xs font-medium text-slate-600">
              Marketplace Account
            </label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName} ({a.channel})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600">
              Active Import Profile
            </label>
            <select
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            >
              {profiles
                .filter((p) => p.status === "ACTIVE")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.profileName} v{p.version} ({p.fileFormat})
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600">
              Report File (max 5 MB)
            </label>
            <input
              type="file"
              accept=".csv,.xlsx"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setPreviewData(null);
              }}
              className="mt-1 w-full text-sm"
            />
          </div>
          <div className="md:col-span-3 flex gap-3">
            <button
              type="submit"
              disabled={pending || !file || !profileId}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {pending ? "Working..." : "Preview Report"}
            </button>
            {previewData?.canCommit && (
              <button
                type="button"
                disabled={pending}
                onClick={handleCommit}
                className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Confirm &amp; Commit Import
              </button>
            )}
          </div>
        </form>

        {error && <p className="mt-3 text-sm text-rose-700">{error}</p>}
        {message && <p className="mt-3 text-sm text-emerald-700">{message}</p>}

        {previewData && (
          <div className="mt-4 rounded border border-slate-200 bg-slate-50 p-4 text-sm">
            <p>
              Total: {previewData.summary.totalRows} · Valid New:{" "}
              {previewData.summary.validNewCount} · Exact Duplicates:{" "}
              {previewData.summary.exactDuplicateCount} · Quarantined Conflicts:{" "}
              {previewData.summary.conflictCount} · Blocking Errors:{" "}
              {previewData.summary.errorCount}
            </p>
            {previewData.summary.errorCount > 0 && (
              <a
                href={`data:text/csv;charset=utf-8,${encodeURIComponent(previewData.errorCsv)}`}
                download="settlement-import-errors.csv"
                className="mt-2 inline-block text-sm font-medium text-rose-700 underline"
              >
                Download Error Report (CSV)
              </a>
            )}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Create Settlement Import Profile Version
        </h2>
        <form onSubmit={handleCreateProfile} className="mt-4 grid gap-3 md:grid-cols-4">
          <input
            type="text"
            placeholder="Profile Name"
            value={newProfileName}
            onChange={(e) => setNewProfileName(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <select
            value={newFileFormat}
            onChange={(e) => setNewFileFormat(e.target.value as "CSV" | "XLSX")}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="CSV">CSV</option>
            <option value="XLSX">XLSX</option>
          </select>
          <input
            type="text"
            placeholder="Settlement ID Column"
            value={colSettlementId}
            onChange={(e) => setColSettlementId(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Settlement Date Column"
            value={colSettlementDate}
            onChange={(e) => setColSettlementDate(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Tx Type Column"
            value={colTxType}
            onChange={(e) => setColTxType(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Amount Column"
            value={colAmount}
            onChange={(e) => setColAmount(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Occurred At Column"
            value={colOccurredAt}
            onChange={(e) => setColOccurredAt(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="External Order Column"
            value={colOrderId}
            onChange={(e) => setColOrderId(e.target.value)}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="External Tx ID Column"
            value={colTxId}
            onChange={(e) => setColTxId(e.target.value)}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="md:col-span-4">
            <button
              type="submit"
              disabled={pending || !accountId}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Create Profile Version
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">Import Profiles ({profiles.length})</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">Name</th>
                <th className="py-2">Version</th>
                <th className="py-2">Format</th>
                <th className="py-2">Status</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {profiles.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 font-medium">{p.profileName}</td>
                  <td className="py-2">v{p.version}</td>
                  <td className="py-2">{p.fileFormat}</td>
                  <td className="py-2">{p.status}</td>
                  <td className="py-2">
                    {p.status === "ACTIVE" && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => handleArchiveProfile(p.id)}
                        className="text-xs font-medium text-rose-700 hover:underline"
                      >
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Import History ({importBatches.length})
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">File</th>
                <th className="py-2">Status</th>
                <th className="py-2">Imported</th>
                <th className="py-2">Duplicates</th>
                <th className="py-2">Conflicts</th>
                <th className="py-2">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {importBatches.map((b) => (
                <tr key={b.id}>
                  <td className="py-2 font-medium">
                    <Link
                      href={`/finance/imports/${b.id}`}
                      className="text-slate-900 underline hover:text-slate-700"
                    >
                      {b.fileName}
                    </Link>
                  </td>
                  <td className="py-2">{b.status}</td>
                  <td className="py-2">{b.importedRows}</td>
                  <td className="py-2">{b.duplicateRows}</td>
                  <td className="py-2">{b.quarantinedRows}</td>
                  <td className="py-2">{b.createdAt.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
