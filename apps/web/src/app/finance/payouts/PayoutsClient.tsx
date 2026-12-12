"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { allocateBankPayoutAction, recordBankPayoutAction } from "@/actions/finance";

interface AccountOption {
  id: string;
  displayName: string;
  channel: string;
}

interface PayoutRow {
  id: string;
  utrNumber: string;
  amountReceived: string;
  currency: string;
  verificationLevel: string;
  receivedAt: string;
}

interface BatchOption {
  id: string;
  externalSettlementId: string;
  expectedPayableAmount: string;
  status: string;
}

export function PayoutsClient({
  accounts,
  payouts,
  positiveBatches,
}: {
  accounts: AccountOption[];
  payouts: PayoutRow[];
  positiveBatches: BatchOption[];
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [utrNumber, setUtrNumber] = useState("");
  const [amountReceived, setAmountReceived] = useState("");
  const [receivedAt, setReceivedAt] = useState(new Date().toISOString().slice(0, 10));
  const [selectedPayoutId, setSelectedPayoutId] = useState(payouts[0]?.id ?? "");
  const [selectedBatchId, setSelectedBatchId] = useState(positiveBatches[0]?.id ?? "");
  const [matchedAmount, setMatchedAmount] = useState("");
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleRecordPayout(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      await recordBankPayoutAction({
        marketplaceAccountId: accountId,
        utrNumber,
        amountReceived,
        currency: "INR",
        receivedAt: new Date(receivedAt),
        idempotencyKey: crypto.randomUUID(),
      });
      setUtrNumber("");
      setAmountReceived("");
      setMessage("Seller-reported bank payout recorded.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record payout");
    } finally {
      setPending(false);
    }
  }

  async function handleAllocate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPayoutId || !selectedBatchId) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      await allocateBankPayoutAction({
        bankPayoutId: selectedPayoutId,
        allocations: [{ settlementBatchId: selectedBatchId, matchedAmount }],
        idempotencyKey: crypto.randomUUID(),
      });
      setMatchedAmount("");
      setMessage("Payout allocated to settlement batch.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Allocation failed");
    } finally {
      setPending(false);
    }
  }

  async function handleUploadEvidence(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPayoutId || !evidenceFile) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.set("bankPayoutId", selectedPayoutId);
      fd.set("idempotencyKey", crypto.randomUUID());
      fd.set("file", evidenceFile);
      const res = await fetch("/api/finance/payouts/evidence", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "Evidence upload failed");
      } else {
        setEvidenceFile(null);
        setMessage("Private Storage evidence attached (status: EVIDENCE_ATTACHED).");
        router.refresh();
      }
    } catch {
      setError("Network error uploading evidence");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-8">
      {error && <p className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {message && <p className="rounded bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">Record Seller-Reported Payout</h2>
        <form onSubmit={handleRecordPayout} className="mt-4 grid gap-4 md:grid-cols-4">
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName} ({a.channel})
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="UTR Number (6-64 chars)"
            value={utrNumber}
            onChange={(e) => setUtrNumber(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Amount INR (e.g. 1500.00)"
            value={amountReceived}
            onChange={(e) => setAmountReceived(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="date"
            value={receivedAt}
            onChange={(e) => setReceivedAt(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="md:col-span-4">
            <button
              type="submit"
              disabled={pending || !accountId}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {pending ? "Saving..." : "Record Payout"}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Allocate Payout to Positive Settlement Batch
        </h2>
        <form onSubmit={handleAllocate} className="mt-4 grid gap-4 md:grid-cols-3">
          <select
            value={selectedPayoutId}
            onChange={(e) => setSelectedPayoutId(e.target.value)}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          >
            {payouts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.utrNumber} (₹{p.amountReceived})
              </option>
            ))}
          </select>
          <select
            value={selectedBatchId}
            onChange={(e) => setSelectedBatchId(e.target.value)}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          >
            {positiveBatches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.externalSettlementId} (₹{b.expectedPayableAmount} · {b.status})
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Matched Amount INR"
            value={matchedAmount}
            onChange={(e) => setMatchedAmount(e.target.value)}
            required
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={pending || !selectedPayoutId || !selectedBatchId}
              className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Allocate Payout
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">
          Attach Private Bank Evidence (PDF / PNG / JPEG / CSV)
        </h2>
        <form onSubmit={handleUploadEvidence} className="mt-4 grid gap-4 md:grid-cols-3">
          <select
            value={selectedPayoutId}
            onChange={(e) => setSelectedPayoutId(e.target.value)}
            className="rounded border border-slate-300 px-3 py-2 text-sm"
          >
            {payouts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.utrNumber} ({p.verificationLevel})
              </option>
            ))}
          </select>
          <input
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.csv"
            onChange={(e) => setEvidenceFile(e.target.files?.[0] ?? null)}
            className="text-sm"
          />
          <button
            type="submit"
            disabled={pending || !selectedPayoutId || !evidenceFile}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            Upload &amp; Attach Evidence
          </button>
        </form>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">Recorded Payouts ({payouts.length})</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">UTR</th>
                <th className="py-2">Amount (INR)</th>
                <th className="py-2">Verification</th>
                <th className="py-2">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payouts.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 font-medium">
                    <Link
                      href={`/finance/payouts/${p.id}`}
                      className="text-slate-900 underline hover:text-slate-700"
                    >
                      {p.utrNumber}
                    </Link>
                  </td>
                  <td className="py-2">₹{p.amountReceived}</td>
                  <td className="py-2">{p.verificationLevel}</td>
                  <td className="py-2">{p.receivedAt.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
