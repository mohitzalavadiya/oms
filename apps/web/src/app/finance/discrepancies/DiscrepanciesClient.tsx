"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { reopenDiscrepancyAction, updateDiscrepancyStatusAction } from "@/actions/finance";

interface DiscrepancyRow {
  id: string;
  category: string;
  status: string;
  expectedAmount: string;
  actualAmount: string;
  varianceAmount: string;
  reopenCount: number;
  resolutionNotes: string;
}

export function DiscrepanciesClient({
  discrepancies,
}: {
  discrepancies: DiscrepancyRow[];
}) {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = discrepancies.filter((d) =>
    statusFilter === "ALL" ? true : d.status === statusFilter
  );

  async function handleResolve(id: string) {
    setPending(true);
    setError(null);
    try {
      await updateDiscrepancyStatusAction({
        discrepancyId: id,
        status: "RESOLVED",
        resolutionNotes: notesById[id]?.trim() || "Verified and resolved by Business Owner",
        idempotencyKey: crypto.randomUUID(),
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resolution failed");
    } finally {
      setPending(false);
    }
  }

  async function handleReopen(id: string) {
    setPending(true);
    setError(null);
    try {
      await reopenDiscrepancyAction({
        discrepancyId: id,
        reopenReason: notesById[id]?.trim() || "Reopened for further review",
        idempotencyKey: crypto.randomUUID(),
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reopen failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <label className="text-sm font-medium text-slate-700">Filter Status:</label>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        >
          <option value="ALL">All ({discrepancies.length})</option>
          <option value="OPEN">OPEN</option>
          <option value="UNDER_REVIEW">UNDER_REVIEW</option>
          <option value="DISPUTED">DISPUTED</option>
          <option value="RESOLVED">RESOLVED</option>
          <option value="WRITTEN_OFF">WRITTEN_OFF</option>
        </select>
      </div>

      {error && <p className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white p-4">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
            <tr>
              <th className="py-2">Category</th>
              <th className="py-2">Status</th>
              <th className="py-2">Variance (INR)</th>
              <th className="py-2">Reopens</th>
              <th className="py-2">Notes</th>
              <th className="py-2">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((d) => (
              <tr key={d.id}>
                <td className="py-2 font-medium">
                  <Link
                    href={`/finance/discrepancies/${d.id}`}
                    className="text-slate-900 underline hover:text-slate-700"
                  >
                    {d.category}
                  </Link>
                </td>
                <td className="py-2">{d.status}</td>
                <td className="py-2">₹{d.varianceAmount}</td>
                <td className="py-2">{d.reopenCount}</td>
                <td className="py-2">
                  <input
                    type="text"
                    placeholder={d.resolutionNotes || "Resolution / reopen notes"}
                    value={notesById[d.id] ?? ""}
                    onChange={(e) =>
                      setNotesById((prev) => ({ ...prev, [d.id]: e.target.value }))
                    }
                    className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                  />
                </td>
                <td className="py-2">
                  {["OPEN", "UNDER_REVIEW", "DISPUTED"].includes(d.status) ? (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => handleResolve(d.id)}
                      className="rounded bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                    >
                      Resolve
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => handleReopen(d.id)}
                      className="rounded bg-amber-700 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                    >
                      Reopen
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
