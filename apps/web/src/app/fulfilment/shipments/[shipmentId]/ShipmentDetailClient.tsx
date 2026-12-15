"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AmazonEasyShipPanel } from "@/components/fulfilment/AmazonEasyShipPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  allocateShipmentItemsAction,
  dispatchShipmentAction,
  initiateRtoAction,
  markShipmentReadyToDispatchAction,
  packShipmentItemsAction,
  recordCarrierHandoverAction,
  recordDeliveryConfirmedAction,
  recordDeliveryFailedAction,
  recordDeliveryRetryAction,
  recordRtoReceivedAction,
  removeShipmentItemAction,
  reverseShipmentDispatchAction,
  updateShipmentMetadataAction,
} from "@/actions/shipments";
import type {
  SerializedCustodySummary,
  SerializedDeliveryEventLog,
  SerializedShipmentDetail,
} from "@/lib/fulfilment/serializers";
import type { SerializedOrderDetail } from "@/lib/orders/serializers";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Package,
  RotateCcw,
  ShieldCheck,
  Truck,
} from "lucide-react";

interface ShipmentDetailClientProps {
  shipment: SerializedShipmentDetail;
  order: SerializedOrderDetail;
  custody: SerializedCustodySummary;
  deliveryLogs: SerializedDeliveryEventLog[];
}

export default function ShipmentDetailClient({
  shipment,
  order,
  custody,
  deliveryLogs,
  easyShip,
}: ShipmentDetailClientProps & {
  easyShip?: {
    isEligible: boolean;
    scheduleId?: string | null;
    scheduleState?: string | null;
    externalShipmentId?: string | null;
    documentId?: string | null;
    documentState?: string | null;
  } | null;
}) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [carrierName, setCarrierName] = useState(shipment.carrierName ?? "");
  const [awbNumber, setAwbNumber] = useState(shipment.awbNumber ?? "");
  const [trackingUrl, setTrackingUrl] = useState(shipment.trackingUrl ?? "");
  const [weightKg, setWeightKg] = useState(shipment.weightKg ?? "");

  // Allocate form
  const [allocOrderItemId, setAllocOrderItemId] = useState(
    order.items[0]?.id ?? ""
  );
  const [allocQty, setAllocQty] = useState("1");

  // Delivery / RTO event form
  const [eventShipmentItemId, setEventShipmentItemId] = useState(
    shipment.items[0]?.id ?? ""
  );
  const [eventQty, setEventQty] = useState("1");
  const [eventReason, setEventReason] = useState("");

  const orderItemById = new Map(order.items.map((i) => [i.id, i]));
  const custodyByItemId = new Map(
    custody.items.map((c) => [c.shipmentItemId, c])
  );

  async function runAction(
    key: string,
    fn: () => Promise<{ success: boolean; message?: string; error?: string }>
  ) {
    if (busyKey) return;
    setFeedback(null);
    setBusyKey(key);
    try {
      const res = await fn();
      if (!res.success) {
        setFeedback({ type: "error", text: res.error ?? "Operation failed." });
        return;
      }
      setFeedback({ type: "success", text: res.message ?? "Updated." });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveMetadata(e: FormEvent) {
    e.preventDefault();
    await runAction("meta", () =>
      updateShipmentMetadataAction({
        shipmentId: shipment.id,
        carrierName: carrierName.trim() || null,
        awbNumber: awbNumber.trim() || null,
        trackingUrl: trackingUrl.trim() || null,
        weightKg: weightKg.trim() || null,
      })
    );
  }

  async function handleAllocate(e: FormEvent) {
    e.preventDefault();
    if (!allocOrderItemId) return;
    await runAction("alloc", () =>
      allocateShipmentItemsAction({
        shipmentId: shipment.id,
        idempotencyKey: `ui-alloc-${shipment.id}-${Date.now()}`,
        items: [{ orderItemId: allocOrderItemId, allocatedQty: Number(allocQty) }],
      })
    );
  }

  async function handlePackAll() {
    if (shipment.items.length === 0) return;
    await runAction("pack", () =>
      packShipmentItemsAction({
        shipmentId: shipment.id,
        idempotencyKey: `ui-pack-${shipment.id}-${Date.now()}`,
        items: shipment.items.map((i) => ({
          shipmentItemId: i.id,
          packedQty: i.allocatedQty,
        })),
      })
    );
  }

  async function handleMarkReady() {
    await runAction("ready", () =>
      markShipmentReadyToDispatchAction({
        shipmentId: shipment.id,
        idempotencyKey: `ui-ready-${shipment.id}-${Date.now()}`,
      })
    );
  }

  async function handleDispatchAll() {
    const dispatchable = shipment.items
      .map((i) => ({
        shipmentItemId: i.id,
        dispatchQty: i.packedQty - i.dispatchedQty,
      }))
      .filter((i) => i.dispatchQty > 0);
    if (dispatchable.length === 0) {
      setFeedback({
        type: "error",
        text: "No packed undispatched units available to dispatch.",
      });
      return;
    }
    await runAction("dispatch", () =>
      dispatchShipmentAction({
        shipmentId: shipment.id,
        dispatchEventId: `ui_disp_${Date.now()}`,
        items: dispatchable,
      })
    );
  }

  async function handleReverseLatestDispatch() {
    const originalDispatches = shipment.dispatchItems.filter(
      (d) => d.entryType === "DISPATCH"
    );
    if (originalDispatches.length === 0) {
      setFeedback({ type: "error", text: "No dispatch rows to reverse." });
      return;
    }
    const latest = originalDispatches[originalDispatches.length - 1]!;
    await runAction("reverse", () =>
      reverseShipmentDispatchAction({
        shipmentId: shipment.id,
        reversalEventId: `ui_rev_${Date.now()}`,
        reason: "Seller pre-handover reversal",
        items: [{ parentDispatchItemId: latest.id, reverseQty: latest.qty }],
      })
    );
  }

  function makeEventId(prefix: string): string {
    return `${prefix}_${Date.now()}`;
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`Shipment ${shipment.id}`}
          description={`Order ${order.externalOrderId} (${order.channel}) · Readiness v${shipment.readinessVersion}`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/fulfilment/shipments">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  All Shipments
                </Link>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/orders/${order.id}`}>View Order</Link>
              </Button>
            </div>
          }
        />

        {feedback && (
          <div
            className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
              feedback.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-red-200 bg-red-50 text-red-700"
            }`}
          >
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Status & Explicit Readiness */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">
                Shipment State & Explicit F.8 Readiness
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={shipment.internalStatus} />
                <StatusBadge status={shipment.handoverStatus} />
                <Badge variant={shipment.isReady ? "default" : "secondary"}>
                  {shipment.isReady
                    ? `READY (v${shipment.readyVersion})`
                    : "NOT READY"}
                </Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-slate-600">
              Readiness is persisted via explicit <span className="font-mono">markShipmentReadyToDispatch</span>{" "}
              (never inferred from AWB/label fields) and automatically invalidated by pre-dispatch item/pack changes.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handlePackAll}
                disabled={busyKey !== null || shipment.items.length === 0}
              >
                <Package className="mr-1.5 h-4 w-4" />
                Pack All Allocated
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleMarkReady}
                disabled={busyKey !== null || shipment.items.length === 0}
              >
                <ShieldCheck className="mr-1.5 h-4 w-4" />
                Mark Ready to Dispatch
              </Button>
              <Button
                size="sm"
                onClick={handleDispatchAll}
                disabled={busyKey !== null || !shipment.isReady}
              >
                <Truck className="mr-1.5 h-4 w-4" />
                Dispatch Ready Units
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleReverseLatestDispatch}
                disabled={busyKey !== null || shipment.dispatchItems.length === 0}
              >
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Reverse Latest Dispatch
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Items & Allocate */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="text-base">
                Shipment Items & Custody ({shipment.items.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {shipment.items.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No items allocated yet. Allocate reserved order items on the right.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">SKU</th>
                        <th className="py-2 pr-3">Alloc / Pack / Disp</th>
                        <th className="py-2 pr-3">Handover / Transit / Deliv</th>
                        <th className="py-2 pr-3">RTO (Prog / Recv)</th>
                        <th className="py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {shipment.items.map((item) => {
                        const ordItem = orderItemById.get(item.orderItemId);
                        const c = custodyByItemId.get(item.id);
                        return (
                          <tr key={item.id}>
                            <td className="py-2.5 pr-3 font-mono font-semibold">
                              {ordItem?.externalSku ?? item.orderItemId}
                            </td>
                            <td className="py-2.5 pr-3">
                              {item.allocatedQty} / {item.packedQty} /{" "}
                              {item.dispatchedQty}
                            </td>
                            <td className="py-2.5 pr-3">
                              {c
                                ? `${c.handedOverQty} / ${c.inTransitQty} / ${c.deliveredQty}`
                                : "0 / 0 / 0"}
                            </td>
                            <td className="py-2.5 pr-3">
                              {c
                                ? `${c.rtoInProgressQty} / ${c.rtoReceivedQty}`
                                : "0 / 0"}
                            </td>
                            <td className="py-2.5">
                              {item.dispatchedQty === 0 && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busyKey !== null}
                                  onClick={() =>
                                    runAction(`rm-${item.id}`, () =>
                                      removeShipmentItemAction({
                                        shipmentId: shipment.id,
                                        shipmentItemId: item.id,
                                        idempotencyKey: `ui-rm-${item.id}-${Date.now()}`,
                                      })
                                    )
                                  }
                                >
                                  Remove
                                </Button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Allocate Order Item</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleAllocate} className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="allocItem">Order Item</Label>
                  <select
                    id="allocItem"
                    value={allocOrderItemId}
                    onChange={(e) => setAllocOrderItemId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-xs"
                  >
                    {order.items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.externalSku} (Qty {i.quantity - i.cancelledQty})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="allocQty">Allocate Qty</Label>
                  <Input
                    id="allocQty"
                    type="number"
                    min="1"
                    required
                    value={allocQty}
                    onChange={(e) => setAllocQty(e.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" disabled={busyKey !== null}>
                  Allocate to Shipment
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>

        {/* Metadata + Delivery/RTO Events */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Carrier & Metadata</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveMetadata} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="carrierName">Carrier Name</Label>
                    <Input
                      id="carrierName"
                      value={carrierName}
                      onChange={(e) => setCarrierName(e.target.value)}
                      placeholder="e.g. Delhivery"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="awbNumber">AWB Number</Label>
                    <Input
                      id="awbNumber"
                      value={awbNumber}
                      onChange={(e) => setAwbNumber(e.target.value)}
                      placeholder="Tracking AWB"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="trackingUrl">Tracking URL</Label>
                    <Input
                      id="trackingUrl"
                      value={trackingUrl}
                      onChange={(e) => setTrackingUrl(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="weightKg">Weight (kg)</Label>
                    <Input
                      id="weightKg"
                      value={weightKg}
                      onChange={(e) => setWeightKg(e.target.value)}
                    />
                  </div>
                </div>
                <Button type="submit" size="sm" disabled={busyKey !== null}>
                  Save Carrier Metadata
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Delivery & RTO Transitions
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {shipment.items.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Allocate and dispatch items before recording delivery/RTO events.
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={eventShipmentItemId}
                      onChange={(e) => setEventShipmentItemId(e.target.value)}
                      className="col-span-2 flex h-9 rounded-md border border-slate-200 bg-white px-2 text-xs"
                    >
                      {shipment.items.map((i) => {
                        const ordItem = orderItemById.get(i.orderItemId);
                        return (
                          <option key={i.id} value={i.id}>
                            {ordItem?.externalSku ?? i.id} (Disp {i.dispatchedQty})
                          </option>
                        );
                      })}
                    </select>
                    <Input
                      type="number"
                      min="1"
                      value={eventQty}
                      onChange={(e) => setEventQty(e.target.value)}
                    />
                  </div>
                  <Input
                    value={eventReason}
                    onChange={(e) => setEventReason(e.target.value)}
                    placeholder="Optional reason / carrier remark"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction("handover", () =>
                          recordCarrierHandoverAction({
                            shipmentId: shipment.id,
                            shipmentItemId: eventShipmentItemId,
                            eventId: makeEventId("ho"),
                            qty: Number(eventQty),
                            reason: eventReason.trim() || null,
                          })
                        )
                      }
                    >
                      Carrier Handover
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction("deliv", () =>
                          recordDeliveryConfirmedAction({
                            shipmentId: shipment.id,
                            shipmentItemId: eventShipmentItemId,
                            eventId: makeEventId("deliv"),
                            qty: Number(eventQty),
                            sourceState: "IN_TRANSIT",
                            reason: eventReason.trim() || null,
                          })
                        )
                      }
                    >
                      Confirm Delivery
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction("fail", () =>
                          recordDeliveryFailedAction({
                            shipmentId: shipment.id,
                            shipmentItemId: eventShipmentItemId,
                            eventId: makeEventId("fail"),
                            qty: Number(eventQty),
                            reason: eventReason.trim() || null,
                          })
                        )
                      }
                    >
                      Delivery Failed
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction("retry", () =>
                          recordDeliveryRetryAction({
                            shipmentId: shipment.id,
                            shipmentItemId: eventShipmentItemId,
                            eventId: makeEventId("retry"),
                            qty: Number(eventQty),
                            reason: eventReason.trim() || null,
                          })
                        )
                      }
                    >
                      Retry Delivery
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction("rto-init", () =>
                          initiateRtoAction({
                            shipmentId: shipment.id,
                            shipmentItemId: eventShipmentItemId,
                            eventId: makeEventId("rto_init"),
                            qty: Number(eventQty),
                            sourceState: "FAILED",
                            reason: eventReason.trim() || null,
                          })
                        )
                      }
                    >
                      Initiate RTO
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction("rto-recv", () =>
                          recordRtoReceivedAction({
                            shipmentId: shipment.id,
                            shipmentItemId: eventShipmentItemId,
                            eventId: makeEventId("rto_recv"),
                            qty: Number(eventQty),
                            reason: eventReason.trim() || null,
                          })
                        )
                      }
                    >
                      Record RTO Received
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Event Log */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Delivery & Custody Event Audit ({deliveryLogs.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {deliveryLogs.length === 0 ? (
              <p className="text-sm text-slate-500">
                No delivery or RTO events recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {deliveryLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex items-center justify-between py-2"
                  >
                    <div>
                      <span className="font-mono font-semibold text-slate-900">
                        {log.action}
                      </span>
                      <span className="ml-2 text-slate-500">
                        {log.metadata ? JSON.stringify(log.metadata) : ""}
                      </span>
                    </div>
                    <span className="text-slate-400">
                      {new Date(log.createdAt).toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata",
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {easyShip?.isEligible === true && (
          <AmazonEasyShipPanel
            orderId={order.id}
            shipmentId={shipment.id}
            scheduleId={easyShip.scheduleId}
            scheduleState={easyShip.scheduleState}
            externalShipmentId={easyShip.externalShipmentId}
            documentId={easyShip.documentId}
            documentState={easyShip.documentState}
          />
        )}
      </ContentContainer>
    </AppShell>
  );
}
