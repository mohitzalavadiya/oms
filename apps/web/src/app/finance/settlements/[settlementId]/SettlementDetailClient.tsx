"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  reconcileSettlementBatchAction,
  reverseFinancialTransactionAction,
} from "@/actions/finance";

interface TxRow {
  id: string;
  transactionType: string;
  amount: string;
  status: string;
  matchStatus: string;
  externalTransactionId: string;
  externalOrderId: string;
  reversedTransactionId: string | null;
  occurredAt: string;
}

export function SettlementDetailClient({
  batch,
  transactions,
  discrepanciesCount,
}: {
  batch: {
    id: string;
    marketplaceAccountId: string;
    grossCreditsAmount: string;
    totalDeductionsAmount: string;
    expectedPayableAmount: string;
    status: string;
    settlementDate: string;
  };
  transactions: TxRow[];
  discrepanciesCount: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleReconcile() {
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const res = await reconcileSettlementBatchAction({
        marketplaceAccountId: batch.marketplaceAccountId,
        settlementBatchId: batch.id,
        idempotencyKey: crypto.randomUUID(),
      });
      setMessage(
        `Reconciled: ${res.autoMatchedCount} matched, ${res.unmatchedCount} unmatched, ${res.discrepanciesOpenedCount} new discrepancies.`
      );
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reconciliation failed");
    } finally {
      setPending(false);
    }
  }

  async function handleReverseTx(txId: string) {
    if (
      !window.confirm(
        "Create an immutable compensating reversal for this posted transaction? The original row will remain preserved."
      )
    ) {
      return;
    }
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      await reverseFinancialTransactionAction({
        financialTransactionId: txId,
        reason: "Manual compensating reversal from Settlement Detail UI",
        idempotencyKey: crypto.randomUUID(),
      });
      setMessage("Compensating reversal transaction created.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reversal failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Gross Credits</p>
          <p className="mt-1 text-lg font-semibold">₹{batch.grossCreditsAmount}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Total Deductions</p>
          <p className="mt-1 text-lg font-semibold text-rose-700">₹{batch.totalDeductionsAmount}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Expected Payable</p>
          <p className="mt-1 text-lg font-semibold">₹{batch.expectedPayableAmount}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs uppercase text-slate-500">Discrepancies</p>
          <p className="mt-1 text-lg font-semibold">{discrepanciesCount}</p>
        </div>
      </section>

      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={handleReconcile}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {pending ? "Working..." : "Reconcile Settlement Batch"}
        </button>
      </div>

      {error && <p className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {message && <p className="rounded bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Financial Transaction Ledger ({transactions.length})
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">Type</th>
                <th className="py-2">Amount (INR)</th>
                <th className="py-2">Status</th>
                <th className="py-2">Match</th>
                <th className="py-2">External Order</th>
                <th className="py-2">Occurred</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transactions.map((t) => (
                <tr key={t.id}>
                  <td className="py-2 font-medium">{t.transactionType}</td>
                  <td className="py-2">₹{t.amount}</td>
                  <td className="py-2">{t.status}</td>
                  <td className="py-2">{t.matchStatus}</td>
                  <td className="py-2">{t.externalOrderId || "—"}</td>
                  <td className="py-2">{t.occurredAt.slice(0, 10)}</td>
                  <td className="py-2">
                    {!t.reversedTransactionId && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => handleReverseTx(t.id)}
                        className="text-xs font-medium text-rose-700 hover:underline disabled:opacity-50"
                      >
                        Reverse
                      </button>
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
