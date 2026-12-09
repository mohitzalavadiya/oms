"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { reopenDiscrepancyAction, updateDiscrepancyStatusAction } from "@/actions/finance";

export function DiscrepancyDetailClient({
  discrepancy,
}: {
  discrepancy: {
    id: string;
    category: string;
    status: string;
    expectedAmount: string;
    actualAmount: string;
    varianceAmount: string;
    settlementBatchId: string | null;
    financialTransactionId: string | null;
    orderId: string | null;
    reopenCount: number;
    resolutionNotes: string;
  };
}) {
  const router = useRouter();
  const [notes, setNotes] = useState(discrepancy.resolutionNotes);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleStatus(status: "RESOLVED" | "WRITTEN_OFF" | "DISPUTED") {
    setPending(true);
    setError(null);
    try {
      await updateDiscrepancyStatusAction({
        discrepancyId: discrepancy.id,
        status,
        resolutionNotes: notes.trim() || `Marked ${status} from detail view`,
        idempotencyKey: crypto.randomUUID(),
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setPending(false);
    }
  }

  async function handleReopen() {
    setPending(true);
    setError(null);
    try {
      await reopenDiscrepancyAction({
        discrepancyId: discrepancy.id,
        reopenReason: notes.trim() || "Reopened from detail view",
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
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-5 text-sm space-y-2">
        <p>
          <span className="font-medium">Expected:</span> ₹{discrepancy.expectedAmount} ·{" "}
          <span className="font-medium">Actual:</span> ₹{discrepancy.actualAmount} ·{" "}
          <span className="font-medium">Variance:</span> ₹{discrepancy.varianceAmount}
        </p>
        <p>
          <span className="font-medium">Settlement Batch:</span>{" "}
          {discrepancy.settlementBatchId ?? "—"}
        </p>
        <p>
          <span className="font-medium">Financial Transaction:</span>{" "}
          {discrepancy.financialTransactionId ?? "—"}
        </p>
        <p>
          <span className="font-medium">Order ID:</span> {discrepancy.orderId ?? "—"}
        </p>
      </section>

      {error && <p className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <label className="block text-sm font-medium text-slate-700">
          Resolution / Reopen Notes
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          className="w-full rounded border border-slate-300 p-2 text-sm"
        />
        <div className="flex flex-wrap gap-2">
          {["OPEN", "UNDER_REVIEW", "DISPUTED"].includes(discrepancy.status) ? (
            <>
              <button
                type="button"
                disabled={pending}
                onClick={() => handleStatus("RESOLVED")}
                className="rounded bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                Resolve
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => handleStatus("WRITTEN_OFF")}
                className="rounded bg-slate-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                Write Off
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={pending}
              onClick={handleReopen}
              className="rounded bg-amber-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              Reopen Discrepancy
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
