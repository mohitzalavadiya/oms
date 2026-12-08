"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  recordRefundRecoveryAction,
  updateRefundDisputeStatusAction,
  updateRefundStatusAction,
} from "@/actions/returns";
import { formatInr, formatIstDateTime, toBadgeStatus } from "@/lib/returns/serializers";

export interface RefundDetailData {
  id: string;
  status: string;
  disputeStatus: string;
  totalRefundAmount: string;
  permittedHeaderAdjustmentAmount: string;
  recoveredHeaderAdjustmentAmount: string;
  recoveredAmount: string;
  disputedAmount: string;
  headerAdjustmentReason: string | null;
  externalRefundId: string | null;
  retryCount: number;
  failureReason: string | null;
  createdAt: string | null;
  order: {
    id: string;
    externalOrderId: string;
    channel: string;
    paymentMethod: string;
    codCollectionStatus: string;
    totalAmount: string;
  };
  returnRequest: {
    id: string;
    returnNumber: string;
    returnType: string;
    status: string;
  } | null;
  items: {
    id: string;
    orderItemId: string;
    externalSku: string;
    title: string;
    quantity: number;
    amount: string;
    recoveredAmount: string;
  }[];
  eligibility: {
    approvedOrderCeiling: string;
    committedOrderRefunds: string;
    remainingOrderCapacity: string;
    eligibilityBlockedReason: string | null;
  };
  auditLogs: {
    id: string;
    action: string;
    createdAt: string | null;
  }[];
}

export function RefundDetailClient({ data }: { data: RefundDetailData }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [nextStatus, setNextStatus] = useState<string>(
    data.status === "FAILED" ? "PENDING" : "APPROVED"
  );
  const [failureReason, setFailureReason] = useState("");

  const [disputeStatus, setDisputeStatus] = useState<string>(data.disputeStatus);
  const [disputedAmount, setDisputedAmount] = useState<string>(data.disputedAmount);
  const [disputeReason, setDisputeReason] = useState("");

  const [recoveryReference, setRecoveryReference] = useState("");
  const [recoveryAmount, setRecoveryAmount] = useState("0.00");
  const [headerRecoveryAmount, setHeaderRecoveryAmount] = useState("0.00");
  const [itemRecoveryById, setItemRecoveryById] = useState<Record<string, string>>({});
  const [recoveryNotes, setRecoveryNotes] = useState("");

  const outstanding = Math.max(
    0,
    Number(data.totalRefundAmount) - Number(data.recoveredAmount)
  ).toFixed(2);

  function handleUpdateStatus() {
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      const res = await updateRefundStatusAction({
        refundTransactionId: data.id,
        nextStatus: nextStatus as never,
        failureReason: nextStatus === "FAILED" ? failureReason.trim() || null : null,
        idempotencyKey: `ui-rfnd-st-${data.id}-${nextStatus}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setSuccessMsg(`Refund status updated to ${nextStatus}.`);
      router.refresh();
    });
  }

  function handleRetryFailed() {
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      const res = await updateRefundStatusAction({
        refundTransactionId: data.id,
        nextStatus: "PENDING",
        idempotencyKey: `ui-rfnd-retry-${data.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setSuccessMsg("Failed refund re-queued to PENDING after backend ceiling revalidation.");
      router.refresh();
    });
  }

  function handleUpdateDispute() {
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      const res = await updateRefundDisputeStatusAction({
        refundTransactionId: data.id,
        disputeStatus: disputeStatus as never,
        disputedAmount: Number(disputedAmount || "0").toFixed(2),
        reason: disputeReason.trim() || null,
        idempotencyKey: `ui-rfnd-disp-${data.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setSuccessMsg(`Dispute state updated to ${disputeStatus}.`);
      router.refresh();
    });
  }

  function handleRecordRecovery() {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!recoveryReference.trim()) {
      setErrorMsg("Recovery reference is required.");
      return;
    }
    const allocations = data.items
      .filter((item) => Number(itemRecoveryById[item.id] ?? "0") > 0)
      .map((item) => ({
        refundItemId: item.id,
        amount: Number(itemRecoveryById[item.id]).toFixed(2),
      }));

    startTransition(async () => {
      const res = await recordRefundRecoveryAction({
        refundTransactionId: data.id,
        recoveryReference: recoveryReference.trim(),
        recoveryAmount: Number(recoveryAmount || "0").toFixed(2),
        headerAdjustmentRecoveryAmount:
          Number(headerRecoveryAmount || "0") > 0
            ? Number(headerRecoveryAmount).toFixed(2)
            : undefined,
        itemAllocations: allocations.length > 0 ? allocations : undefined,
        notes: recoveryNotes.trim() || null,
        idempotencyKey: `ui-rfnd-rec-${data.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setRecoveryReference("");
      setRecoveryAmount("0.00");
      setHeaderRecoveryAmount("0.00");
      setItemRecoveryById({});
      setSuccessMsg("Refund recovery recorded and reconciled.");
      router.refresh();
    });
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`Refund ${data.id}`}
          description={`Order ${data.order.externalOrderId} (${data.order.channel} · ${data.order.paymentMethod})`}
          breadcrumbs={[
            { label: "Returns", href: "/returns" },
            { label: "Refunds", href: "/returns/refunds" },
            { label: data.id },
          ]}
          actions={
            data.status === "FAILED" ? (
              <Button size="sm" onClick={handleRetryFailed} disabled={isPending}>
                <RefreshCw className="mr-1.5 h-4 w-4" />
                Retry Failed Refund (FAILED → PENDING)
              </Button>
            ) : undefined
          }
        />

        {errorMsg && (
          <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <div className="flex items-center gap-2 font-medium">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          </div>
        )}
        {successMsg && (
          <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
            {successMsg}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <DetailSection title="Refund Item Allocations & Recovery">
              <div className="space-y-2 text-xs">
                {data.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border p-3"
                  >
                    <div>
                      <div className="font-medium text-sm">{item.title}</div>
                      <div className="text-muted-foreground">
                        SKU: {item.externalSku} · Qty: {item.quantity}
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div className="font-semibold">Allocated: {formatInr(item.amount)}</div>
                      <div className="text-muted-foreground">
                        Recovered: {formatInr(item.recoveredAmount)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </DetailSection>

            <DetailSection title="Record Recovery Allocation">
              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label>Recovery Reference</Label>
                    <Input
                      value={recoveryReference}
                      onChange={(e) => setRecoveryReference(e.target.value)}
                      placeholder="UTR / Settlement ID"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Total Recovery Amount (INR)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      min={0}
                      value={recoveryAmount}
                      onChange={(e) => setRecoveryAmount(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Header Adjustment Recovery</Label>
                    <Input
                      type="number"
                      step="0.01"
                      min={0}
                      value={headerRecoveryAmount}
                      onChange={(e) => setHeaderRecoveryAmount(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>Per-Item Recovery Allocations (must sum + header to Total Recovery)</Label>
                  <div className="space-y-1.5 rounded border p-2 text-xs">
                    {data.items.map((item) => {
                      const remaining = Math.max(
                        0,
                        Number(item.amount) - Number(item.recoveredAmount)
                      ).toFixed(2);
                      return (
                        <div key={item.id} className="flex items-center justify-between gap-2">
                          <span>
                            {item.externalSku} (Remaining: {formatInr(remaining)})
                          </span>
                          <Input
                            type="number"
                            step="0.01"
                            min={0}
                            className="h-7 w-28"
                            value={itemRecoveryById[item.id] ?? "0.00"}
                            onChange={(e) =>
                              setItemRecoveryById((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1">
                  <Label>Recovery Notes</Label>
                  <Input
                    value={recoveryNotes}
                    onChange={(e) => setRecoveryNotes(e.target.value)}
                    placeholder="Optional credit note / payout batch reference"
                  />
                </div>
                <Button size="sm" onClick={handleRecordRecovery} disabled={isPending}>
                  Record Recovery
                </Button>
              </div>
            </DetailSection>

            <DetailSection title="Audit Trail">
              {data.auditLogs.length === 0 ? (
                <div className="text-xs text-muted-foreground">No audit events recorded.</div>
              ) : (
                <div className="space-y-1.5 text-xs">
                  {data.auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between rounded border px-2.5 py-1.5"
                    >
                      <span className="font-mono">{log.action}</span>
                      <span className="text-muted-foreground">
                        {formatIstDateTime(log.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </DetailSection>
          </div>

          <div className="space-y-6">
            <DetailSection title="Refund Accounting Summary">
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Refund Status</dt>
                  <dd>
                    <StatusBadge status={toBadgeStatus(data.status)} label={data.status} />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Dispute Status</dt>
                  <dd>
                    <StatusBadge
                      status={toBadgeStatus(data.disputeStatus)}
                      label={data.disputeStatus}
                    />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Total Refund</dt>
                  <dd className="font-semibold">{formatInr(data.totalRefundAmount)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Recovered</dt>
                  <dd>{formatInr(data.recoveredAmount)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Unrecovered Gap</dt>
                  <dd>{formatInr(outstanding)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Disputed Amount</dt>
                  <dd>{formatInr(data.disputedAmount)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Retry Count</dt>
                  <dd className="tabular-nums">{data.retryCount}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Order Ceiling</dt>
                  <dd>{formatInr(data.eligibility.approvedOrderCeiling)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Order Remaining</dt>
                  <dd>{formatInr(data.eligibility.remainingOrderCapacity)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Order</dt>
                  <dd>
                    <Link
                      href={`/orders/${data.order.id}`}
                      className="text-primary hover:underline"
                    >
                      {data.order.externalOrderId}
                    </Link>
                  </dd>
                </div>
                {data.returnRequest && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Return</dt>
                    <dd>
                      <Link
                        href={`/returns/${data.returnRequest.id}`}
                        className="text-primary hover:underline"
                      >
                        {data.returnRequest.returnNumber}
                      </Link>
                    </dd>
                  </div>
                )}
              </dl>
            </DetailSection>

            <DetailSection title="Update Refund Status">
              <div className="space-y-3 text-sm">
                <div className="space-y-1">
                  <Label>Next Status</Label>
                  <Select
                    value={nextStatus}
                    onValueChange={(val) => val && setNextStatus(val)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="APPROVED">APPROVED</SelectItem>
                      <SelectItem value="REJECTED">REJECTED</SelectItem>
                      <SelectItem value="PENDING">PENDING (Retry)</SelectItem>
                      <SelectItem value="INITIATED">INITIATED</SelectItem>
                      <SelectItem value="COMPLETED">COMPLETED</SelectItem>
                      <SelectItem value="FAILED">FAILED</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {nextStatus === "FAILED" && (
                  <div className="space-y-1">
                    <Label>Failure Reason</Label>
                    <Input
                      value={failureReason}
                      onChange={(e) => setFailureReason(e.target.value)}
                      placeholder="Gateway / payout failure reason"
                    />
                  </div>
                )}
                <Button
                  size="sm"
                  className="w-full"
                  disabled={isPending}
                  onClick={handleUpdateStatus}
                >
                  Apply Status Transition
                </Button>
              </div>
            </DetailSection>

            <DetailSection title="Update Dispute State">
              <div className="space-y-3 text-sm">
                <div className="space-y-1">
                  <Label>Dispute Status</Label>
                  <Select
                    value={disputeStatus}
                    onValueChange={(val) => val && setDisputeStatus(val)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="NONE">NONE</SelectItem>
                      <SelectItem value="DISPUTED">DISPUTED</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Disputed Amount (INR)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    min={0}
                    value={disputedAmount}
                    onChange={(e) => setDisputedAmount(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Reason</Label>
                  <Input
                    value={disputeReason}
                    onChange={(e) => setDisputeReason(e.target.value)}
                    placeholder="Marketplace / buyer dispute note"
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  disabled={isPending}
                  onClick={handleUpdateDispute}
                >
                  Save Dispute State
                </Button>
              </div>
            </DetailSection>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
