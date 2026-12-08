"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  PackageCheck,
  Plus,
  Truck,
  Wallet,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  closeShortReceiptAction,
  recordReturnReceiptAction,
  upsertReturnShipmentAction,
} from "@/actions/returns";
import { formatInr, formatIstDateTime, toBadgeStatus } from "@/lib/returns/serializers";

export interface ReturnDetailData {
  id: string;
  returnNumber: string;
  returnType: string;
  status: string;
  externalReturnId: string | null;
  reasonCode: string | null;
  reasonNotes: string | null;
  requestedAt: string | null;
  closedAt: string | null;
  order: {
    id: string;
    externalOrderId: string;
    channel: string;
    paymentMethod: string;
    totalAmount: string;
  };
  items: {
    id: string;
    orderItemId: string;
    externalSku: string;
    title: string;
    expectedQty: number;
    receivedQty: number;
    shortReceivedQty: number;
    restockedQty: number;
    damagedQty: number;
    rejectedQty: number;
    scrappedQty: number;
    inspections: {
      id: string;
      disposition: string;
      status: string;
      inspectedQty: number;
      inspectedAt: string | null;
    }[];
  }[];
  shipments: {
    id: string;
    carrierName: string;
    awbNumber: string | null;
    trackingUrl: string | null;
    status: string;
    notes: string | null;
    deliveredAt: string | null;
    items: {
      id: string;
      returnItemId: string;
      expectedQty: number;
      shippedQty: number;
      receivedQty: number;
      shortReceivedQty: number;
    }[];
  }[];
  refundTransactions: {
    id: string;
    status: string;
    disputeStatus: string;
    totalRefundAmount: string;
    recoveredAmount: string;
    disputedAmount: string;
    createdAt: string | null;
  }[];
}

export function ReturnDetailClient({ data }: { data: ReturnDetailData }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Parcel upsert dialog state
  const [parcelOpen, setParcelOpen] = useState(false);
  const [editingShipmentId, setEditingShipmentId] = useState<string | null>(null);
  const [directHandoff, setDirectHandoff] = useState(false);
  const [carrierName, setCarrierName] = useState("");
  const [awbNumber, setAwbNumber] = useState("");
  const [trackingUrl, setTrackingUrl] = useState("");
  const [shipmentStatus, setShipmentStatus] = useState("IN_TRANSIT");
  const [shipmentNotes, setShipmentNotes] = useState("");
  const [parcelQtyByReturnItemId, setParcelQtyByReturnItemId] = useState<Record<string, number>>({});

  // Physical receipt dialog state
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptNotes, setReceiptNotes] = useState("");
  const [receiptDeltaByShipmentItemId, setReceiptDeltaByShipmentItemId] = useState<
    Record<string, number>
  >({});

  // Short receipt closure confirmation dialog
  const [shortCloseOpen, setShortCloseOpen] = useState(false);
  const [shortCloseShipmentId, setShortCloseShipmentId] = useState<string | null>(null);
  const [shortCloseReason, setShortCloseReason] = useState("");

  const itemById = new Map(data.items.map((item) => [item.id, item]));

  function openNewParcelDialog() {
    setActionError(null);
    setEditingShipmentId(null);
    setDirectHandoff(false);
    setCarrierName("");
    setAwbNumber("");
    setTrackingUrl("");
    setShipmentStatus("IN_TRANSIT");
    setShipmentNotes("");
    const defaults: Record<string, number> = {};
    for (const item of data.items) {
      const remaining = Math.max(0, item.expectedQty - item.receivedQty - item.shortReceivedQty);
      if (remaining > 0) defaults[item.id] = remaining;
    }
    setParcelQtyByReturnItemId(defaults);
    setParcelOpen(true);
  }

  function openEditParcelDialog(s: ReturnDetailData["shipments"][number]) {
    setActionError(null);
    setEditingShipmentId(s.id);
    const isDirect = s.carrierName === "DIRECT_HANDOFF";
    setDirectHandoff(isDirect);
    setCarrierName(s.carrierName);
    setAwbNumber(s.awbNumber ?? "");
    setTrackingUrl(s.trackingUrl ?? "");
    setShipmentStatus(s.status);
    setShipmentNotes(s.notes ?? "");
    const qtys: Record<string, number> = {};
    for (const si of s.items) {
      qtys[si.returnItemId] = si.expectedQty;
    }
    setParcelQtyByReturnItemId(qtys);
    setParcelOpen(true);
  }

  function handleSaveParcel() {
    setActionError(null);
    const resolvedCarrier = directHandoff ? "DIRECT_HANDOFF" : carrierName.trim();
    if (!resolvedCarrier) {
      setActionError("Carrier name is required unless Direct Handoff is enabled.");
      return;
    }
    const items = Object.entries(parcelQtyByReturnItemId)
      .filter(([, qty]) => qty > 0)
      .map(([returnItemId, expectedQty]) => ({
        returnItemId,
        expectedQty,
        shippedQty: expectedQty,
      }));

    startTransition(async () => {
      const res = await upsertReturnShipmentAction({
        returnRequestId: data.id,
        returnShipmentId: editingShipmentId,
        carrierName: resolvedCarrier,
        awbNumber: directHandoff ? null : awbNumber.trim() || null,
        trackingUrl: directHandoff ? null : trackingUrl.trim() || null,
        status: shipmentStatus as never,
        notes: shipmentNotes.trim() || null,
        items: items.length > 0 ? items : undefined,
        idempotencyKey: `ui-parcel-${data.id}-${editingShipmentId ?? "new"}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setActionError(res.error);
        return;
      }
      setParcelOpen(false);
      setActionSuccess("Return parcel saved.");
      router.refresh();
    });
  }

  function openReceiptDialog() {
    setActionError(null);
    setReceiptNotes("");
    const defaults: Record<string, number> = {};
    for (const s of data.shipments) {
      for (const si of s.items) {
        const remaining = Math.max(0, si.expectedQty - si.receivedQty - si.shortReceivedQty);
        if (remaining > 0) defaults[si.id] = remaining;
      }
    }
    setReceiptDeltaByShipmentItemId(defaults);
    setReceiptOpen(true);
  }

  function handleRecordReceipt() {
    setActionError(null);
    const lines = Object.entries(receiptDeltaByShipmentItemId)
      .filter(([, delta]) => delta > 0)
      .map(([returnShipmentItemId, receivedQtyDelta]) => ({
        returnShipmentItemId,
        receivedQtyDelta,
      }));

    if (lines.length === 0) {
      setActionError("Enter a positive received quantity delta for at least one parcel line.");
      return;
    }

    startTransition(async () => {
      const res = await recordReturnReceiptAction({
        returnRequestId: data.id,
        lines,
        notes: receiptNotes.trim() || null,
        idempotencyKey: `ui-receipt-${data.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setActionError(res.error);
        return;
      }
      setReceiptOpen(false);
      setActionSuccess("Physical warehouse receipt recorded.");
      router.refresh();
    });
  }

  function handleConfirmShortClose() {
    if (!shortCloseShipmentId) return;
    setActionError(null);
    startTransition(async () => {
      const res = await closeShortReceiptAction({
        returnRequestId: data.id,
        returnShipmentId: shortCloseShipmentId,
        reason: shortCloseReason.trim() || "Short receipt confirmed in Returns UI",
        idempotencyKey: `ui-short-close-${shortCloseShipmentId}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setActionError(res.error);
        return;
      }
      setShortCloseOpen(false);
      setShortCloseShipmentId(null);
      setActionSuccess("Short receipt closed explicitly.");
      router.refresh();
    });
  }

  const hasReceivableLines = data.shipments.some((s) =>
    s.items.some((si) => si.expectedQty - si.receivedQty - si.shortReceivedQty > 0)
  );

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`Return ${data.returnNumber}`}
          description={`Origin: ${data.returnType} · Order ${data.order.externalOrderId} (${data.order.channel})`}
          breadcrumbs={[
            { label: "Returns", href: "/returns" },
            { label: data.returnNumber },
          ]}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={openNewParcelDialog}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add / Link Parcel
              </Button>
              {hasReceivableLines && (
                <Button size="sm" onClick={openReceiptDialog}>
                  <CheckCircle2 className="mr-1.5 h-4 w-4" />
                  Record Physical Receipt
                </Button>
              )}
              <Button asChild variant="outline" size="sm">
                <Link href={`/returns/qc?search=${encodeURIComponent(data.returnNumber)}`}>
                  <PackageCheck className="mr-1.5 h-4 w-4" />
                  QC Queue
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`/returns/refunds?orderId=${encodeURIComponent(data.order.id)}`}>
                  <Wallet className="mr-1.5 h-4 w-4" />
                  Refunds
                </Link>
              </Button>
            </div>
          }
        />

        {actionError && (
          <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {actionError}
          </div>
        )}
        {actionSuccess && (
          <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
            {actionSuccess}
          </div>
        )}

        <div className="mb-4 rounded-md border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">Physical Receipt Rule: </span>
          Carrier <code className="rounded bg-muted px-1">DELIVERED</code> tracking events do not
          mark items physically received or release stock into QC. Warehouse staff must record
          physical receipt or explicitly close short receipts.
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <DetailSection title="Return Items & QC Breakdown">
              <div className="space-y-3">
                {data.items.map((item) => {
                  const inspected =
                    item.restockedQty + item.damagedQty + item.rejectedQty + item.scrappedQty;
                  const awaitingQc = Math.max(0, item.receivedQty - inspected);
                  return (
                    <div key={item.id} className="rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="font-medium">{item.title}</div>
                          <div className="text-xs text-muted-foreground">
                            SKU: {item.externalSku}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5 text-xs">
                          <Badge variant="outline">Expected: {item.expectedQty}</Badge>
                          <Badge variant="secondary">Received: {item.receivedQty}</Badge>
                          {item.shortReceivedQty > 0 && (
                            <Badge variant="destructive">Short: {item.shortReceivedQty}</Badge>
                          )}
                          {awaitingQc > 0 && (
                            <Badge className="bg-amber-600 text-white">
                              Awaiting QC: {awaitingQc}
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span>Restocked: {item.restockedQty}</span>
                        <span>Damaged/Hold: {item.damagedQty}</span>
                        <span>Rejected: {item.rejectedQty}</span>
                        <span>Scrapped: {item.scrappedQty}</span>
                      </div>

                      {item.inspections.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2 border-t pt-2">
                          {item.inspections.map((insp) => (
                            <Link
                              key={insp.id}
                              href={`/returns/qc/${insp.id}`}
                              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs hover:bg-muted"
                            >
                              <span>{insp.disposition}</span>
                              <span className="text-muted-foreground">×{insp.inspectedQty}</span>
                              <StatusBadge
                                status={toBadgeStatus(insp.status)}
                                label={insp.status}
                              />
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </DetailSection>

            <DetailSection title="Return Parcels & Physical Receipt">
              {data.shipments.length === 0 ? (
                <div className="text-sm text-muted-foreground">
                  No return parcel linked yet. Add a carrier AWB or record a Direct Handoff parcel
                  before recording physical receipt.
                </div>
              ) : (
                <div className="space-y-4">
                  {data.shipments.map((s) => {
                    const hasOpenShort = s.items.some(
                      (si) => si.expectedQty - si.receivedQty - si.shortReceivedQty > 0
                    );
                    return (
                      <Card key={s.id}>
                        <CardHeader className="pb-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <CardTitle className="flex items-center gap-2 text-sm">
                              <Truck className="h-4 w-4 text-muted-foreground" />
                              <span>{s.carrierName}</span>
                              {s.awbNumber && (
                                <span className="font-mono text-xs text-muted-foreground">
                                  ({s.awbNumber})
                                </span>
                              )}
                            </CardTitle>
                            <div className="flex items-center gap-2">
                              <StatusBadge
                                status={toBadgeStatus(s.status)}
                                label={`Carrier: ${s.status}`}
                              />
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openEditParcelDialog(s)}
                              >
                                Edit Parcel
                              </Button>
                              {hasOpenShort && (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => {
                                    setShortCloseShipmentId(s.id);
                                    setShortCloseReason("");
                                    setShortCloseOpen(true);
                                  }}
                                >
                                  Close Short Receipt
                                </Button>
                              )}
                            </div>
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-2 text-xs">
                          {s.deliveredAt && (
                            <div className="text-muted-foreground">
                              Carrier delivered at: {formatIstDateTime(s.deliveredAt)} (does not
                              auto-receive inventory)
                            </div>
                          )}
                          {s.notes && <div className="text-muted-foreground">Notes: {s.notes}</div>}
                          <div className="space-y-1">
                            {s.items.map((si) => {
                              const ri = itemById.get(si.returnItemId);
                              return (
                                <div
                                  key={si.id}
                                  className="flex items-center justify-between rounded bg-muted/40 px-2.5 py-1.5"
                                >
                                  <span>{ri?.externalSku ?? si.returnItemId}</span>
                                  <span className="tabular-nums">
                                    Expected {si.expectedQty} · Received {si.receivedQty}
                                    {si.shortReceivedQty > 0
                                      ? ` · Short ${si.shortReceivedQty}`
                                      : ""}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </DetailSection>
          </div>

          <div className="space-y-6">
            <DetailSection title="Return Overview">
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Status</dt>
                  <dd>
                    <StatusBadge status={toBadgeStatus(data.status)} label={data.status} />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Origin Type</dt>
                  <dd className="font-medium">{data.returnType}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Order</dt>
                  <dd>
                    <Link
                      href={`/orders/${data.order.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {data.order.externalOrderId}
                    </Link>
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Payment</dt>
                  <dd>{data.order.paymentMethod}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Order Total</dt>
                  <dd>{formatInr(data.order.totalAmount)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Requested</dt>
                  <dd className="text-xs">{formatIstDateTime(data.requestedAt)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Closed</dt>
                  <dd className="text-xs">{formatIstDateTime(data.closedAt)}</dd>
                </div>
                {data.reasonCode && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Reason</dt>
                    <dd>{data.reasonCode}</dd>
                  </div>
                )}
              </dl>
            </DetailSection>

            <DetailSection title="Linked Refunds">
              {data.refundTransactions.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  No refund transactions linked to this return yet.
                </div>
              ) : (
                <div className="space-y-2">
                  {data.refundTransactions.map((rt) => (
                    <Link
                      key={rt.id}
                      href={`/returns/refunds/${rt.id}`}
                      className="block rounded-md border p-2.5 text-xs hover:bg-muted/50"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">{formatInr(rt.totalRefundAmount)}</span>
                        <div className="flex gap-1">
                          <StatusBadge status={toBadgeStatus(rt.status)} label={rt.status} />
                          <StatusBadge
                            status={toBadgeStatus(rt.disputeStatus)}
                            label={rt.disputeStatus}
                          />
                        </div>
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        Recovered: {formatInr(rt.recoveredAmount)} · Disputed:{" "}
                        {formatInr(rt.disputedAmount)}
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </DetailSection>
          </div>
        </div>

        {/* Upsert Parcel Dialog */}
        <Dialog open={parcelOpen} onOpenChange={setParcelOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{editingShipmentId ? "Update Return Parcel" : "Add Return Parcel"}</DialogTitle>
              <DialogDescription>
                Link carrier AWB details or select Direct Handoff for walk-in/manual warehouse drop.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <div className="flex items-center gap-2">
                <input
                  id="direct-handoff"
                  type="checkbox"
                  checked={directHandoff}
                  onChange={(e) => setDirectHandoff(e.target.checked)}
                />
                <Label htmlFor="direct-handoff">Direct Handoff (no carrier AWB)</Label>
              </div>
              {!directHandoff && (
                <>
                  <div className="space-y-1">
                    <Label>Carrier Name</Label>
                    <Input
                      value={carrierName}
                      onChange={(e) => setCarrierName(e.target.value)}
                      placeholder="e.g. Delhivery"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label>AWB Number</Label>
                      <Input
                        value={awbNumber}
                        onChange={(e) => setAwbNumber(e.target.value)}
                        placeholder="AWB12345"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Tracking URL (optional)</Label>
                      <Input
                        value={trackingUrl}
                        onChange={(e) => setTrackingUrl(e.target.value)}
                        placeholder="https://..."
                      />
                    </div>
                  </div>
                </>
              )}
              <div className="space-y-1">
                <Label>Carrier Status</Label>
                <Select
                  value={shipmentStatus}
                  onValueChange={(val) => val && setShipmentStatus(val)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PENDING">PENDING</SelectItem>
                    <SelectItem value="IN_TRANSIT">IN_TRANSIT</SelectItem>
                    <SelectItem value="DELIVERED">DELIVERED (Carrier Only)</SelectItem>
                    <SelectItem value="LOST">LOST</SelectItem>
                    <SelectItem value="CANCELLED">CANCELLED</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Parcel Item Quantities</Label>
                <div className="space-y-1.5 rounded border p-2">
                  {data.items.map((item) => (
                    <div key={item.id} className="flex items-center justify-between text-xs">
                      <span>
                        {item.externalSku} (Exp: {item.expectedQty})
                      </span>
                      <Input
                        type="number"
                        min={0}
                        max={item.expectedQty}
                        className="h-7 w-20"
                        value={parcelQtyByReturnItemId[item.id] ?? 0}
                        onChange={(e) =>
                          setParcelQtyByReturnItemId((prev) => ({
                            ...prev,
                            [item.id]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <Label>Notes</Label>
                <Input value={shipmentNotes} onChange={(e) => setShipmentNotes(e.target.value)} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setParcelOpen(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button onClick={handleSaveParcel} disabled={isPending}>
                {isPending ? "Saving..." : "Save Parcel"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Physical Receipt Dialog */}
        <Dialog open={receiptOpen} onOpenChange={setReceiptOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Record Physical Warehouse Receipt</DialogTitle>
              <DialogDescription>
                Enter the physical quantity received now. Only physically received units enter the
                QC queue.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              {data.shipments.map((s) =>
                s.items.map((si) => {
                  const remaining = Math.max(
                    0,
                    si.expectedQty - si.receivedQty - si.shortReceivedQty
                  );
                  if (remaining <= 0) return null;
                  const ri = itemById.get(si.returnItemId);
                  return (
                    <div
                      key={si.id}
                      className="flex items-center justify-between rounded border p-2 text-xs"
                    >
                      <div>
                        <div className="font-medium">{ri?.externalSku ?? si.returnItemId}</div>
                        <div className="text-muted-foreground">
                          Parcel: {s.carrierName} {s.awbNumber ? `(${s.awbNumber})` : ""} ·
                          Remaining: {remaining}
                        </div>
                      </div>
                      <Input
                        type="number"
                        min={0}
                        max={remaining}
                        className="h-8 w-20"
                        value={receiptDeltaByShipmentItemId[si.id] ?? 0}
                        onChange={(e) =>
                          setReceiptDeltaByShipmentItemId((prev) => ({
                            ...prev,
                            [si.id]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                      />
                    </div>
                  );
                })
              )}
              <div className="space-y-1">
                <Label>Warehouse Receipt Notes</Label>
                <Input
                  value={receiptNotes}
                  onChange={(e) => setReceiptNotes(e.target.value)}
                  placeholder="Optional dock / seal notes"
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setReceiptOpen(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button onClick={handleRecordReceipt} disabled={isPending}>
                {isPending ? "Recording..." : "Confirm Physical Receipt"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Short Receipt Closure Confirmation */}
        <Dialog open={shortCloseOpen} onOpenChange={setShortCloseOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-destructive">
                <AlertTriangle className="h-5 w-5" />
                Confirm Explicit Short Receipt Closure
              </DialogTitle>
              <DialogDescription>
                This explicitly closes all remaining unreceived expected units on this parcel as
                short-received. Those units cannot be QC inspected later.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label>Closure Reason</Label>
              <Input
                value={shortCloseReason}
                onChange={(e) => setShortCloseReason(e.target.value)}
                placeholder="e.g. Parcel arrived empty / carrier short delivery"
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShortCloseOpen(false)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button variant="destructive" onClick={handleConfirmShortClose} disabled={isPending}>
                {isPending ? "Closing..." : "Confirm Short Closure"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ContentContainer>
    </AppShell>
  );
}
