"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Plus, ShieldAlert } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  getOrderRefundEligibilityAction,
  recordRefundTransactionAction,
} from "@/actions/returns";
import { formatInr, formatIstDateTime, toBadgeStatus } from "@/lib/returns/serializers";

export interface RefundListRow {
  id: string;
  externalRefundId: string | null;
  status: string;
  disputeStatus: string;
  totalRefundAmount: string;
  recoveredAmount: string;
  disputedAmount: string;
  createdAt: string | null;
  order: {
    id: string;
    externalOrderId: string;
    channel: string;
    paymentMethod: string;
    codCollectionStatus: string;
  };
  returnRequest: {
    id: string;
    returnNumber: string;
  } | null;
  itemCount: number;
}

export interface OrderOptionForRefund {
  id: string;
  externalOrderId: string;
  channel: string;
  paymentMethod: string;
}

interface OrderEligibility {
  orderId: string;
  externalOrderId: string;
  channel: string;
  paymentMethod: string;
  codCollectionStatus: string;
  codCollectedAmount: string;
  activeOrderCeiling: string;
  approvedOrderCeiling: string;
  committedOrderRefunds: string;
  remainingOrderCapacity: string;
  eligibilityBlockedReason: string | null;
  items: {
    orderItemId: string;
    externalSku: string;
    title: string;
    eligibleQty: number;
    itemCeiling: string;
    committedAmount: string;
    remainingCapacity: string;
  }[];
}

interface RefundsListClientProps {
  rows: RefundListRow[];
  total: number;
  page: number;
  pageSize: number;
  initialFilters: {
    search: string;
    status: string;
    disputeStatus: string;
    orderId: string;
  };
  orderOptions: OrderOptionForRefund[];
}

export function RefundsListClient({
  rows,
  total,
  page,
  pageSize,
  initialFilters,
  orderOptions,
}: RefundsListClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [searchValue, setSearchValue] = useState(initialFilters.search);
  const [statusFilter, setStatusFilter] = useState(initialFilters.status);
  const [disputeFilter, setDisputeFilter] = useState(initialFilters.disputeStatus);

  const [createOpen, setCreateOpen] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState(
    initialFilters.orderId || orderOptions[0]?.id || ""
  );
  const [eligibility, setEligibility] = useState<OrderEligibility | null>(null);
  const [loadingEligibility, setLoadingEligibility] = useState(false);
  const [externalRefundId, setExternalRefundId] = useState("");
  const [prepaidCaptureVerified, setPrepaidCaptureVerified] = useState(false);
  const [prepaidCaptureReference, setPrepaidCaptureReference] = useState("");
  const [marketplaceContractualEvidence, setMarketplaceContractualEvidence] = useState("");
  const [itemAmounts, setItemAmounts] = useState<Record<string, { qty: number; amount: string }>>(
    {}
  );
  const [formError, setFormError] = useState<string | null>(null);

  function pushFilters(next: {
    search?: string;
    status?: string;
    disputeStatus?: string;
    page?: number;
  }) {
    const qs = new URLSearchParams();
    const s = next.search !== undefined ? next.search : searchValue;
    const st = next.status !== undefined ? next.status : statusFilter;
    const ds = next.disputeStatus !== undefined ? next.disputeStatus : disputeFilter;
    const p = next.page ?? 1;
    if (s.trim()) qs.set("search", s.trim());
    if (st && st !== "ALL") qs.set("status", st);
    if (ds && ds !== "ALL") qs.set("disputeStatus", ds);
    if (initialFilters.orderId) qs.set("orderId", initialFilters.orderId);
    if (p > 1) qs.set("page", String(p));
    const q = qs.toString();
    router.push(q ? `/returns/refunds?${q}` : "/returns/refunds");
  }

  function loadOrderEligibility(orderId: string) {
    if (!orderId) return;
    setLoadingEligibility(true);
    setFormError(null);
    getOrderRefundEligibilityAction(orderId).then((res) => {
      setLoadingEligibility(false);
      if (!res.ok) {
        setEligibility(null);
        setFormError(res.error);
        return;
      }
      setEligibility({
        ...res.data,
        items: res.data.items.map((item) => ({
          ...item,
          title: item.title ?? item.externalSku,
        })),
      });
      const nextAmounts: Record<string, { qty: number; amount: string }> = {};
      for (const item of res.data.items) {
        nextAmounts[item.orderItemId] = {
          qty: Math.min(1, Math.max(0, item.eligibleQty)),
          amount: item.remainingCapacity,
        };
      }
      setItemAmounts(nextAmounts);
    });
  }

  function handleSubmitRefund() {
    if (!eligibility) return;
    setFormError(null);
    const items = eligibility.items
      .filter((item) => {
        const entry = itemAmounts[item.orderItemId];
        return entry && entry.qty > 0 && Number(entry.amount) > 0;
      })
      .map((item) => {
        const entry = itemAmounts[item.orderItemId];
        return {
          orderItemId: item.orderItemId,
          quantity: entry.qty,
          amount: Number(entry.amount).toFixed(2),
        };
      });

    if (items.length === 0) {
      setFormError("Enter a positive refund amount (> 0.00) for at least one order item.");
      return;
    }

    startTransition(async () => {
      const res = await recordRefundTransactionAction({
        orderId: eligibility.orderId,
        externalRefundId: externalRefundId.trim() || null,
        prepaidCaptureVerified:
          eligibility.paymentMethod === "PREPAID" ? prepaidCaptureVerified : undefined,
        prepaidCaptureReference:
          eligibility.paymentMethod === "PREPAID"
            ? prepaidCaptureReference.trim() || null
            : undefined,
        marketplaceContractualEvidence:
          marketplaceContractualEvidence.trim() || null,
        items,
        idempotencyKey: `ui-refund-${eligibility.orderId}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setFormError(res.error);
        return;
      }
      setCreateOpen(false);
      router.push(`/returns/refunds/${res.data.refundTransactionId}`);
      router.refresh();
    });
  }

  const columns: DataTableColumn<RefundListRow>[] = [
    {
      id: "id",
      header: "Refund",
      cell: (row) => (
        <div className="space-y-0.5">
          <Link
            href={`/returns/refunds/${row.id}`}
            className="font-mono text-xs font-semibold text-primary hover:underline"
          >
            {row.id}
          </Link>
          {row.externalRefundId && (
            <div className="text-xs text-muted-foreground">Ext: {row.externalRefundId}</div>
          )}
        </div>
      ),
    },
    {
      id: "order",
      header: "Order / Return",
      cell: (row) => (
        <div className="space-y-0.5 text-xs">
          <Link href={`/orders/${row.order.id}`} className="font-medium hover:underline">
            {row.order.externalOrderId}
          </Link>
          <div className="text-muted-foreground">
            {row.order.channel} · {row.order.paymentMethod}
            {row.returnRequest && (
              <>
                {" · "}
                <Link href={`/returns/${row.returnRequest.id}`} className="hover:underline">
                  {row.returnRequest.returnNumber}
                </Link>
              </>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "status",
      header: "Refund Status",
      cell: (row) => <StatusBadge status={toBadgeStatus(row.status)} label={row.status} />,
    },
    {
      id: "disputeStatus",
      header: "Dispute Status",
      cell: (row) => (
        <StatusBadge
          status={toBadgeStatus(row.disputeStatus)}
          label={
            row.disputeStatus === "DISPUTED"
              ? `DISPUTED (${formatInr(row.disputedAmount)})`
              : "NONE"
          }
        />
      ),
    },
    {
      id: "amounts",
      header: "Total / Recovered",
      cell: (row) => (
        <div className="text-xs tabular-nums">
          <div className="font-semibold">{formatInr(row.totalRefundAmount)}</div>
          <div className="text-muted-foreground">
            Recovered: {formatInr(row.recoveredAmount)}
          </div>
        </div>
      ),
    },
    {
      id: "createdAt",
      header: "Created (IST)",
      cell: (row) => (
        <span className="text-xs text-muted-foreground">{formatIstDateTime(row.createdAt)}</span>
      ),
    },
    {
      id: "open",
      header: "",
      cell: (row) => (
        <Button asChild size="sm" variant="outline">
          <Link href={`/returns/refunds/${row.id}`}>
            Detail <ArrowRight className="ml-1 h-3.5 w-3.5" />
          </Link>
        </Button>
      ),
    },
  ];

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Refunds & Disputes"
          description="Track refund transactions, backend-enforced order ceilings, independent dispute states, and recovery allocations."
          breadcrumbs={[{ label: "Returns", href: "/returns" }, { label: "Refunds" }]}
          actions={
            <Button
              size="sm"
              onClick={() => {
                setCreateOpen(true);
                if (selectedOrderId) loadOrderEligibility(selectedOrderId);
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Create Refund
            </Button>
          }
        />

        <div className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center">
            <div className="flex-1">
              <SearchFilterBar
                searchValue={searchValue}
                onSearchChange={(val) => {
                  setSearchValue(val);
                  pushFilters({ search: val, page: 1 });
                }}
                searchPlaceholder="Search refund ID, external refund ID, or order ID..."
              />
            </div>
            <div className="w-full md:w-44">
              <Select
                value={statusFilter}
                onValueChange={(val) => {
                  const nextVal = val ?? "ALL";
                  setStatusFilter(nextVal);
                  pushFilters({ status: nextVal, page: 1 });
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Refund Status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Statuses</SelectItem>
                  <SelectItem value="PENDING">PENDING</SelectItem>
                  <SelectItem value="APPROVED">APPROVED</SelectItem>
                  <SelectItem value="INITIATED">INITIATED</SelectItem>
                  <SelectItem value="COMPLETED">COMPLETED</SelectItem>
                  <SelectItem value="FAILED">FAILED</SelectItem>
                  <SelectItem value="REJECTED">REJECTED</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="w-full md:w-44">
              <Select
                value={disputeFilter}
                onValueChange={(val) => {
                  const nextVal = val ?? "ALL";
                  setDisputeFilter(nextVal);
                  pushFilters({ disputeStatus: nextVal, page: 1 });
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Dispute Status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Disputes</SelectItem>
                  <SelectItem value="NONE">NONE</SelectItem>
                  <SelectItem value="DISPUTED">DISPUTED</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DataTable
            columns={columns}
            data={rows}
            emptyMessage="No refund transactions found."
          />

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Showing {rows.length} of {total} refunds (Page {page} of {totalPages})
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => pushFilters({ page: page - 1 })}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => pushFilters({ page: page + 1 })}
              >
                Next
              </Button>
            </div>
          </div>
        </div>

        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Create Refund Transaction</DialogTitle>
              <DialogDescription>
                Refund eligibility and per-item ceilings are computed by the backend ledger.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 text-sm">
              <div className="space-y-1.5">
                <Label>Order</Label>
                <Select
                  value={selectedOrderId}
                  onValueChange={(val) => {
                    if (!val) return;
                    setSelectedOrderId(val);
                    loadOrderEligibility(val);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select an order" />
                  </SelectTrigger>
                  <SelectContent>
                    {orderOptions.map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {o.externalOrderId} ({o.channel} · {o.paymentMethod})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {loadingEligibility && (
                <div className="text-xs text-muted-foreground">
                  Loading backend refund ceilings...
                </div>
              )}

              {eligibility && (
                <>
                  <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/30 p-3 text-xs sm:grid-cols-4">
                    <div>
                      <div className="text-muted-foreground">Payment</div>
                      <div className="font-semibold">
                        {eligibility.paymentMethod}
                        {eligibility.paymentMethod === "COD"
                          ? ` (${eligibility.codCollectionStatus})`
                          : ""}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Approved Ceiling</div>
                      <div className="font-semibold">
                        {formatInr(eligibility.approvedOrderCeiling)}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Committed</div>
                      <div className="font-semibold">
                        {formatInr(eligibility.committedOrderRefunds)}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Remaining</div>
                      <div className="font-semibold">
                        {formatInr(eligibility.remainingOrderCapacity)}
                      </div>
                    </div>
                  </div>

                  {eligibility.eligibilityBlockedReason && (
                    <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{eligibility.eligibilityBlockedReason}</span>
                    </div>
                  )}

                  {eligibility.paymentMethod === "PREPAID" && (
                    <div className="space-y-2 rounded-md border p-3">
                      <label className="flex items-center gap-2 text-xs font-medium">
                        <input
                          type="checkbox"
                          checked={prepaidCaptureVerified}
                          onChange={(e) => setPrepaidCaptureVerified(e.target.checked)}
                        />
                        Prepaid payment capture verified
                      </label>
                      <Input
                        value={prepaidCaptureReference}
                        onChange={(e) => setPrepaidCaptureReference(e.target.value)}
                        placeholder="Capture / UTR / Gateway Reference"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label>External Refund ID (optional)</Label>
                      <Input
                        value={externalRefundId}
                        onChange={(e) => setExternalRefundId(e.target.value)}
                        placeholder="e.g. RFND-1001"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Marketplace Contractual Evidence (if applicable)</Label>
                      <Input
                        value={marketplaceContractualEvidence}
                        onChange={(e) => setMarketplaceContractualEvidence(e.target.value)}
                        placeholder="Settlement / Claim ID"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label>Item Allocations</Label>
                    <div className="max-h-48 space-y-2 overflow-y-auto rounded border p-2 text-xs">
                      {eligibility.items.map((item) => (
                        <div
                          key={item.orderItemId}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{item.title}</div>
                            <div className="text-muted-foreground">
                              SKU: {item.externalSku} · Remaining:{" "}
                              {formatInr(item.remainingCapacity)}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Input
                              type="number"
                              min={0}
                              max={item.eligibleQty}
                              className="h-7 w-16"
                              value={itemAmounts[item.orderItemId]?.qty ?? 0}
                              onChange={(e) =>
                                setItemAmounts((prev) => ({
                                  ...prev,
                                  [item.orderItemId]: {
                                    qty: Math.max(0, Number(e.target.value) || 0),
                                    amount: prev[item.orderItemId]?.amount ?? "0.00",
                                  },
                                }))
                              }
                            />
                            <Input
                              type="number"
                              step="0.01"
                              min={0}
                              className="h-7 w-24"
                              value={itemAmounts[item.orderItemId]?.amount ?? "0.00"}
                              onChange={(e) =>
                                setItemAmounts((prev) => ({
                                  ...prev,
                                  [item.orderItemId]: {
                                    qty: prev[item.orderItemId]?.qty ?? 1,
                                    amount: e.target.value,
                                  },
                                }))
                              }
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {formError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {formError}
                </div>
              )}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button onClick={handleSubmitRefund} disabled={isPending || loadingEligibility}>
                {isPending ? "Submitting..." : "Create Refund Transaction"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ContentContainer>
    </AppShell>
  );
}
