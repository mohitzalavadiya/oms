"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { reverseBankReconciliationMatchAction } from "@/actions/finance";

interface MatchRow {
  id: string;
  settlementBatchId: string;
  allocationSequence: number;
  matchedAmount: string;
  status: string;
  reversalReason: string;
  createdAt: string;
}

export function PayoutDetailClient({
  payout,
  matches,
}: {
  payout: {
    id: string;
    utrNumber: string;
    amountReceived: string;
    currency: string;
    verificationLevel: string;
    evidenceBucket: string | null;
    evidencePath: string | null;
    receivedAt: string;
  };
  matches: MatchRow[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function handleReverseMatch(matchId: string) {
    if (!window.confirm("Reverse this payout allocation? Capacity will be restored.")) {
      return;
    }
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      await reverseBankReconciliationMatchAction({
        matchId,
        reversalReason: "Reversed from Bank Payout Detail UI",
        idempotencyKey: crypto.randomUUID(),
      });
      setMessage("Reconciliation match reversed.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reversal failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-5 text-sm space-y-2">
        <p>
          <span className="font-medium">Amount Received:</span> ₹{payout.amountReceived}{" "}
          {payout.currency}
        </p>
        <p>
          <span className="font-medium">Verification Level:</span> {payout.verificationLevel}
        </p>
        <p>
          <span className="font-medium">Evidence:</span>{" "}
          {payout.evidenceBucket && payout.evidencePath
            ? `${payout.evidenceBucket}/${payout.evidencePath}`
            : "None attached"}
        </p>
      </section>

      {error && <p className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {message && <p className="rounded bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Allocation &amp; Match History ({matches.length})
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">Seq</th>
                <th className="py-2">Settlement Batch</th>
                <th className="py-2">Matched (INR)</th>
                <th className="py-2">Status</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {matches.map((m) => (
                <tr key={m.id}>
                  <td className="py-2">#{m.allocationSequence}</td>
                  <td className="py-2">{m.settlementBatchId}</td>
                  <td className="py-2">₹{m.matchedAmount}</td>
                  <td className="py-2">{m.status}</td>
                  <td className="py-2">
                    {m.status === "ACTIVE" ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => handleReverseMatch(m.id)}
                        className="text-xs font-medium text-rose-700 hover:underline disabled:opacity-50"
                      >
                        Reverse Match
                      </button>
                    ) : (
                      <span className="text-xs text-slate-500">{m.reversalReason}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
