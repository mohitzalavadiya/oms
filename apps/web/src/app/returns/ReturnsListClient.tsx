"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, ArrowRight, PackageCheck } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { createReturnRequestAction } from "@/actions/returns";
import { formatIstDateTime, toBadgeStatus } from "@/lib/returns/serializers";

export interface ReturnListRow {
  id: string;
  returnNumber: string;
  returnType: string;
  status: string;
  externalReturnId: string | null;
  reasonCode: string | null;
  requestedAt: string | null;
  order: {
    id: string;
    externalOrderId: string;
    channel: string;
    paymentMethod: string;
  };
  totalExpectedQty: number;
  totalReceivedQty: number;
  totalShortQty: number;
  shipmentCount: number;
  latestAwb: string | null;
  latestShipmentStatus: string | null;
}

export interface OrderOptionForReturn {
  id: string;
  externalOrderId: string;
  channel: string;
  items: {
    id: string;
    externalSku: string;
    title: string;
    eligibleQty: number;
  }[];
}

interface ReturnsListClientProps {
  rows: ReturnListRow[];
  total: number;
  page: number;
  pageSize: number;
  initialFilters: {
    search: string;
    status: string;
    returnType: string;
    orderId: string;
  };
  orderOptions: OrderOptionForReturn[];
}

const STATUS_TABS = [
  { id: "ALL", label: "All Returns" },
  { id: "REQUESTED", label: "Requested" },
  { id: "APPROVED", label: "Approved" },
  { id: "IN_TRANSIT", label: "In Transit" },
  { id: "RECEIVED", label: "Received" },
  { id: "QC_IN_PROGRESS", label: "QC In Progress" },
  { id: "QC_COMPLETED", label: "QC Completed" },
  { id: "CLOSED", label: "Closed" },
];

export function ReturnsListClient({
  rows,
  total,
  page,
  pageSize,
  initialFilters,
  orderOptions,
}: ReturnsListClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [searchValue, setSearchValue] = useState(initialFilters.search);
  const [selectedStatus, setSelectedStatus] = useState(
    initialFilters.status === "ALL" ? "all" : initialFilters.status
  );
  const [typeFilter, setTypeFilter] = useState(initialFilters.returnType);

  const [cirOpen, setCirOpen] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState(
    initialFilters.orderId || orderOptions[0]?.id || ""
  );
  const [reasonCode, setReasonCode] = useState("CUSTOMER_DEFECT");
  const [reasonNotes, setReasonNotes] = useState("");
  const [externalReturnId, setExternalReturnId] = useState("");
  const [autoApprove, setAutoApprove] = useState(true);
  const [itemQtyById, setItemQtyById] = useState<Record<string, number>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const selectedOrder = orderOptions.find((o) => o.id === selectedOrderId);

  function pushFilters(next: {
    search?: string;
    status?: string;
    returnType?: string;
    page?: number;
  }) {
    const qs = new URLSearchParams();
    const s = next.search !== undefined ? next.search : searchValue;
    const st =
      next.status !== undefined
        ? next.status
        : selectedStatus === "all"
          ? "ALL"
          : selectedStatus;
    const rt = next.returnType !== undefined ? next.returnType : typeFilter;
    const p = next.page ?? 1;
    if (s.trim()) qs.set("search", s.trim());
    if (st && st !== "ALL") qs.set("status", st);
    if (rt && rt !== "ALL") qs.set("returnType", rt);
    if (initialFilters.orderId) qs.set("orderId", initialFilters.orderId);
    if (p > 1) qs.set("page", String(p));
    const query = qs.toString();
    router.push(query ? `/returns?${query}` : "/returns");
  }

  function handleOpenCirDialog() {
    setFormError(null);
    const defaultOrder = orderOptions.find((o) => o.id === selectedOrderId) ?? orderOptions[0];
    if (defaultOrder) {
      setSelectedOrderId(defaultOrder.id);
      const initialQty: Record<string, number> = {};
      for (const item of defaultOrder.items) {
        if (item.eligibleQty > 0) initialQty[item.id] = 1;
      }
      setItemQtyById(initialQty);
    }
    setCirOpen(true);
  }

  function handleSubmitCir() {
    setFormError(null);
    if (!selectedOrder) {
      setFormError("Select an order first.");
      return;
    }
    const selectedItems = selectedOrder.items
      .filter((item) => (itemQtyById[item.id] ?? 0) > 0)
      .map((item) => ({
        orderItemId: item.id,
        expectedQty: Number(itemQtyById[item.id] ?? 0),
      }));

    if (selectedItems.length === 0) {
      setFormError("Specify expected quantity (> 0) for at least one order item.");
      return;
    }

    startTransition(async () => {
      const res = await createReturnRequestAction({
        orderId: selectedOrder.id,
        externalReturnId: externalReturnId.trim() || null,
        reasonCode: reasonCode.trim() || null,
        reasonNotes: reasonNotes.trim() || null,
        autoApprove,
        items: selectedItems,
        idempotencyKey: `ui-cir-${selectedOrder.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setFormError(res.error);
        return;
      }
      setCirOpen(false);
      router.push(`/returns/${res.data.id}`);
      router.refresh();
    });
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const columns: DataTableColumn<ReturnListRow>[] = [
    {
      id: "returnNumber",
      header: "Return",
      cell: (row) => (
        <div className="space-y-0.5">
          <Link
            href={`/returns/${row.id}`}
            className="font-semibold text-primary hover:underline"
          >
            {row.returnNumber}
          </Link>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Badge variant="outline" className="text-[10px]">
              {row.returnType}
            </Badge>
            {row.externalReturnId && <span>Ext: {row.externalReturnId}</span>}
          </div>
        </div>
      ),
    },
    {
      id: "order",
      header: "Order",
      cell: (row) => (
        <div className="space-y-0.5">
          <Link
            href={`/orders/${row.order.id}`}
            className="font-medium hover:underline"
          >
            {row.order.externalOrderId}
          </Link>
          <div className="text-xs text-muted-foreground">
            {row.order.channel} · {row.order.paymentMethod}
          </div>
        </div>
      ),
    },
    {
      id: "quantities",
      header: "Qty (Rec / Exp)",
      cell: (row) => (
        <div className="text-sm tabular-nums">
          <span className="font-medium">{row.totalReceivedQty}</span>
          <span className="text-muted-foreground"> / {row.totalExpectedQty}</span>
          {row.totalShortQty > 0 && (
            <div className="text-xs text-amber-600 dark:text-amber-400">
              Short closed: {row.totalShortQty}
            </div>
          )}
        </div>
      ),
    },
    {
      id: "parcel",
      header: "Parcel / AWB",
      cell: (row) =>
        row.shipmentCount > 0 ? (
          <div className="space-y-0.5 text-xs">
            <div className="font-mono">{row.latestAwb || "DIRECT_HANDOFF / No AWB"}</div>
            {row.latestShipmentStatus && (
              <div className="text-muted-foreground">
                Carrier: {row.latestShipmentStatus} ({row.shipmentCount} parcel
                {row.shipmentCount > 1 ? "s" : ""})
              </div>
            )}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">No parcel linked</span>
        ),
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => <StatusBadge status={toBadgeStatus(row.status)} label={row.status} />,
    },
    {
      id: "requestedAt",
      header: "Requested (IST)",
      cell: (row) => (
        <span className="text-xs text-muted-foreground">
          {formatIstDateTime(row.requestedAt)}
        </span>
      ),
    },
    {
      id: "actions",
      header: "",
      cell: (row) => (
        <Button asChild size="sm" variant="outline">
          <Link href={`/returns/${row.id}`}>
            Open <ArrowRight className="ml-1 h-3.5 w-3.5" />
          </Link>
        </Button>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Returns"
          description="Track customer-initiated returns (CIR) and RTO returns, parcel handoffs, and physical warehouse receipts."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href="/returns/qc">
                  <PackageCheck className="mr-1.5 h-4 w-4" />
                  QC Queue
                </Link>
              </Button>
              <Button size="sm" onClick={handleOpenCirDialog}>
                <Plus className="mr-1.5 h-4 w-4" />
                Create CIR Return
              </Button>
            </div>
          }
        />

        <div className="space-y-4">
          <Tabs
            value={selectedStatus === "all" ? "ALL" : selectedStatus}
            onValueChange={(val) => {
              const nextVal = val === "ALL" ? "all" : val;
              setSelectedStatus(nextVal);
              pushFilters({ status: val, page: 1 });
            }}
          >
            <TabsList className="flex flex-wrap h-auto">
              {STATUS_TABS.map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id} className="text-xs">
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex-1">
              <SearchFilterBar
                searchValue={searchValue}
                onSearchChange={(val) => {
                  setSearchValue(val);
                  pushFilters({ search: val, page: 1 });
                }}
                selectedStatus={selectedStatus}
                onStatusChange={setSelectedStatus}
                searchPlaceholder="Search return #, external return ID, order ID, or AWB..."
              />
            </div>
            <div className="w-full md:w-48">
              <Select
                value={typeFilter}
                onValueChange={(val) => {
                  const nextVal = val ?? "ALL";
                  setTypeFilter(nextVal);
                  pushFilters({ returnType: nextVal, page: 1 });
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Return Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Types</SelectItem>
                  <SelectItem value="CUSTOMER_RETURN">Customer Return (CIR)</SelectItem>
                  <SelectItem value="RTO">RTO Return</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DataTable
            columns={columns}
            data={rows}
            emptyMessage="No returns found matching your filters."
          />

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Showing {rows.length} of {total} return requests (Page {page} of {totalPages})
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

        <Dialog open={cirOpen} onOpenChange={setCirOpen}>
          <DialogContent className="max-w-xl">
            <DialogHeader>
              <DialogTitle>Create Customer-Initiated Return (CIR)</DialogTitle>
              <DialogDescription>
                Select a workspace order and specify expected return quantities per item.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="cir-order">Order</Label>
                <Select
                  value={selectedOrderId}
                  onValueChange={(val) => {
                    if (!val) return;
                    setSelectedOrderId(val);
                    const ord = orderOptions.find((o) => o.id === val);
                    const nextQty: Record<string, number> = {};
                    for (const item of ord?.items ?? []) {
                      if (item.eligibleQty > 0) nextQty[item.id] = 1;
                    }
                    setItemQtyById(nextQty);
                  }}
                >
                  <SelectTrigger id="cir-order">
                    <SelectValue placeholder="Select an order" />
                  </SelectTrigger>
                  <SelectContent>
                    {orderOptions.map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {o.externalOrderId} ({o.channel})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="cir-ext-id">External Return ID (optional)</Label>
                  <Input
                    id="cir-ext-id"
                    value={externalReturnId}
                    onChange={(e) => setExternalReturnId(e.target.value)}
                    placeholder="e.g. AMZ-RET-9012"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cir-reason">Reason Code</Label>
                  <Input
                    id="cir-reason"
                    value={reasonCode}
                    onChange={(e) => setReasonCode(e.target.value)}
                    placeholder="CUSTOMER_DEFECT"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cir-notes">Reason Notes</Label>
                <Input
                  id="cir-notes"
                  value={reasonNotes}
                  onChange={(e) => setReasonNotes(e.target.value)}
                  placeholder="Optional customer note"
                />
              </div>

              <div className="flex items-center gap-2 text-sm">
                <input
                  id="cir-auto-approve"
                  type="checkbox"
                  checked={autoApprove}
                  onChange={(e) => setAutoApprove(e.target.checked)}
                />
                <Label htmlFor="cir-auto-approve">Auto-approve return upon creation</Label>
              </div>

              <div className="space-y-2">
                <Label>Order Items (Expected Return Qty)</Label>
                <div className="max-h-48 space-y-2 overflow-y-auto rounded-md border p-2">
                  {selectedOrder?.items.length ? (
                    selectedOrder.items.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{item.title}</div>
                          <div className="text-muted-foreground">
                            SKU: {item.externalSku} · Max eligible: {item.eligibleQty}
                          </div>
                        </div>
                        <Input
                          type="number"
                          min={0}
                          max={item.eligibleQty}
                          className="h-8 w-20"
                          value={itemQtyById[item.id] ?? 0}
                          onChange={(e) =>
                            setItemQtyById((prev) => ({
                              ...prev,
                              [item.id]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                        />
                      </div>
                    ))
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      No order items available.
                    </div>
                  )}
                </div>
              </div>

              {formError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {formError}
                </div>
              )}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setCirOpen(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button onClick={handleSubmitCir} disabled={isPending}>
                {isPending ? "Creating..." : "Create Return"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ContentContainer>
    </AppShell>
  );
}
