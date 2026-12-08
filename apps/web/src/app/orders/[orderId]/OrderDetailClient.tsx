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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  cancelOrderAction,
  cancelOrderItemsAction,
  mapOrderItemSkuAction,
  reserveOrderItemsAction,
  updateOrderCodStatusAction,
} from "@/actions/orders";
import { createShipmentAction } from "@/actions/shipments";
import type {
  SerializedOrderDetail,
  SerializedOrderReservation,
} from "@/lib/orders/serializers";
import type { CodCollectionStatus } from "@oms/database";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  PackageCheck,
  Truck,
  XCircle,
} from "lucide-react";

interface VariantOption {
  id: string;
  internalSku: string;
  productTitle: string;
  variantTitle: string | null;
}

interface OrderDetailClientProps {
  order: SerializedOrderDetail;
  reservationsByItemId: Record<string, SerializedOrderReservation[]>;
  activeVariantOptions: VariantOption[];
  warehouseId: string | null;
}

export default function OrderDetailClient({
  order,
  reservationsByItemId,
  activeVariantOptions,
  warehouseId,
}: OrderDetailClientProps) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [variantChoiceByItem, setVariantChoiceByItem] = useState<
    Record<string, string>
  >(() => {
    const init: Record<string, string> = {};
    for (const item of order.items) {
      init[item.id] = activeVariantOptions[0]?.id ?? "";
    }
    return init;
  });

  const [codStatus, setCodStatus] = useState<CodCollectionStatus>(
    order.codCollectionStatus
  );
  const [codAmount, setCodAmount] = useState(order.codCollectedAmount);

  async function handleMapSku(orderItemId: string) {
    const productVariantId = variantChoiceByItem[orderItemId];
    if (!productVariantId || busyKey) return;
    setFeedback(null);
    setBusyKey(`map-${orderItemId}`);
    try {
      const res = await mapOrderItemSkuAction({
        orderItemId,
        productVariantId,
      });
      if (!res.success) {
        setFeedback({ type: "error", text: res.error ?? "Failed to map SKU." });
        return;
      }
      setFeedback({ type: "success", text: res.message ?? "SKU mapped." });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReserveAll() {
    if (busyKey) return;
    const eligibleItems = order.items
      .filter((i) => i.productVariantId && i.quantity - i.cancelledQty > 0)
      .map((i) => ({
        orderItemId: i.id,
        requestedQty: i.quantity - i.cancelledQty,
        idempotencyKey: `ui-res-${i.id}-${Date.now()}`,
      }));
    if (eligibleItems.length === 0) {
      setFeedback({
        type: "error",
        text: "Map item SKUs to active variants before reserving inventory.",
      });
      return;
    }
    setFeedback(null);
    setBusyKey("reserve");
    try {
      const res = await reserveOrderItemsAction(
        {
          ...(warehouseId ? { warehouseId } : {}),
          items: eligibleItems,
        },
        order.id
      );
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to reserve inventory.",
        });
        return;
      }
      setFeedback({
        type: "success",
        text: res.message ?? "Inventory reservation processed.",
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUpdateCod(e: FormEvent) {
    e.preventDefault();
    if (busyKey) return;
    setFeedback(null);
    setBusyKey("cod");
    try {
      const res = await updateOrderCodStatusAction({
        orderId: order.id,
        codCollectionStatus: codStatus,
        codCollectedAmount: codAmount.trim(),
        idempotencyKey: `ui-cod-${order.id}-${Date.now()}`,
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to update COD status.",
        });
        return;
      }
      setFeedback({
        type: "success",
        text: res.message ?? "COD status updated.",
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCancelOrder() {
    if (busyKey) return;
    setFeedback(null);
    setBusyKey("cancel-order");
    try {
      const res = await cancelOrderAction({
        orderId: order.id,
        ...(warehouseId ? { warehouseId } : {}),
        idempotencyKey: `ui-cancel-${order.id}-${Date.now()}`,
        reason: "Cancelled by seller from Order Detail",
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to cancel order.",
        });
        return;
      }
      setFeedback({ type: "success", text: "Order cancelled." });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCancelSingleItem(orderItemId: string, remainingQty: number) {
    if (busyKey || remainingQty <= 0) return;
    setFeedback(null);
    setBusyKey(`cancel-item-${orderItemId}`);
    try {
      const res = await cancelOrderItemsAction({
        orderId: order.id,
        ...(warehouseId ? { warehouseId } : {}),
        idempotencyKey: `ui-cancel-item-${orderItemId}-${Date.now()}`,
        items: [{ orderItemId, cancelQty: 1 }],
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to cancel order item quantity.",
        });
        return;
      }
      setFeedback({ type: "success", text: "Cancelled 1 unit on item." });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateShipment() {
    if (busyKey) return;
    setFeedback(null);
    setBusyKey("create-shipment");
    try {
      const res = await createShipmentAction({
        orderId: order.id,
        ...(warehouseId ? { warehouseId } : {}),
      });
      if (!res.success || !res.data) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to create shipment.",
        });
        return;
      }
      router.push(`/fulfilment/shipments/${res.data.shipmentId}`);
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`Order ${order.externalOrderId}`}
          description={`${order.channel} · ${order.paymentMethod} · Ordered ${new Date(
            order.orderedAt
          ).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/orders">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  All Orders
                </Link>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/returns?orderId=${encodeURIComponent(order.id)}`}>
                  Returns
                </Link>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/returns/refunds?orderId=${encodeURIComponent(order.id)}`}>
                  Refunds
                </Link>
              </Button>
              {order.orderStatus === "PENDING" && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleReserveAll}
                    disabled={busyKey !== null}
                  >
                    <PackageCheck className="mr-1.5 h-4 w-4" />
                    {busyKey === "reserve" ? "Reserving..." : "Reserve Inventory"}
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleCreateShipment}
                    disabled={busyKey !== null}
                  >
                    <Truck className="mr-1.5 h-4 w-4" />
                    {busyKey === "create-shipment"
                      ? "Creating..."
                      : "Create Shipment"}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={handleCancelOrder}
                    disabled={busyKey !== null}
                  >
                    <XCircle className="mr-1.5 h-4 w-4" />
                    {busyKey === "cancel-order" ? "Cancelling..." : "Cancel Order"}
                  </Button>
                </>
              )}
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

        {/* Summary */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Order Summary</CardTitle>
              <StatusBadge status={order.orderStatus} />
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-500">Customer</p>
              <p className="font-medium text-slate-900">
                {order.customerName ?? "—"}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Subtotal / Discount</p>
              <p className="font-medium text-slate-900">
                {order.currency} {order.subtotalAmount} / {order.discountAmount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Tax / Shipping</p>
              <p className="font-medium text-slate-900">
                {order.currency} {order.taxAmount} / {order.shippingAmount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Order Total</p>
              <p className="text-base font-bold text-slate-900">
                {order.currency} {order.totalAmount}
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Line Items */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Order Items ({order.items.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Line Key / External SKU</th>
                    <th className="py-2 pr-3">Qty (Cancelled)</th>
                    <th className="py-2 pr-3">Line Total</th>
                    <th className="py-2 pr-3">Reserved</th>
                    <th className="py-2 pr-3">Variant Mapping</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {order.items.map((item) => {
                    const reservations = reservationsByItemId[item.id] ?? [];
                    const activeReserved = reservations.reduce(
                      (sum, r) =>
                        sum + Math.max(0, r.reservedQty - r.consumedQty - r.releasedQty),
                      0
                    );
                    const remainingQty = item.quantity - item.cancelledQty;
                    return (
                      <tr key={item.id}>
                        <td className="py-3 pr-3">
                          <p className="font-mono font-semibold text-slate-900">
                            {item.externalSku}
                          </p>
                          <p className="text-slate-500">
                            Key: {item.externalLineKey}
                            {item.title ? ` · ${item.title}` : ""}
                          </p>
                        </td>
                        <td className="py-3 pr-3">
                          {item.quantity} ({item.cancelledQty} cancelled)
                        </td>
                        <td className="py-3 pr-3 font-medium">
                          {item.currency} {item.lineTotal}
                        </td>
                        <td className="py-3 pr-3">{activeReserved}</td>
                        <td className="py-3 pr-3">
                          {item.productVariantId ? (
                            <Badge variant="outline" className="font-mono">
                              Mapped ({item.productVariantId.slice(0, 8)}…)
                            </Badge>
                          ) : activeVariantOptions.length === 0 ? (
                            <span className="text-amber-700">
                              No active catalog variants
                            </span>
                          ) : (
                            <div className="flex items-center gap-2">
                              <select
                                value={variantChoiceByItem[item.id] ?? ""}
                                onChange={(e) =>
                                  setVariantChoiceByItem((prev) => ({
                                    ...prev,
                                    [item.id]: e.target.value,
                                  }))
                                }
                                className="h-8 rounded border border-slate-200 bg-white px-2 text-xs"
                              >
                                {activeVariantOptions.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.internalSku} — {v.productTitle}
                                  </option>
                                ))}
                              </select>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleMapSku(item.id)}
                                disabled={busyKey !== null}
                              >
                                Map
                              </Button>
                            </div>
                          )}
                        </td>
                        <td className="py-3">
                          {order.orderStatus === "PENDING" && remainingQty > 0 && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                handleCancelSingleItem(item.id, remainingQty)
                              }
                              disabled={busyKey !== null}
                            >
                              Cancel 1
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        {/* COD & Shipments */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {order.paymentMethod === "COD" && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">COD Collection</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleUpdateCod} className="space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="codStatus">Status</Label>
                    <select
                      id="codStatus"
                      value={codStatus}
                      onChange={(e) =>
                        setCodStatus(e.target.value as CodCollectionStatus)
                      }
                      className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                    >
                      <option value="UNVERIFIED">UNVERIFIED</option>
                      <option value="PARTIALLY_COLLECTED">
                        PARTIALLY_COLLECTED
                      </option>
                      <option value="COLLECTED">COLLECTED</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="codAmount">Collected Amount (INR)</Label>
                    <Input
                      id="codAmount"
                      value={codAmount}
                      onChange={(e) => setCodAmount(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={busyKey !== null}>
                    {busyKey === "cod" ? "Updating..." : "Update COD Status"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Order Shipments ({order.shipments.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {order.shipments.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No shipments created yet for this order.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {order.shipments.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between py-2.5 text-sm"
                    >
                      <div>
                        <Link
                          href={`/fulfilment/shipments/${s.id}`}
                          className="font-mono text-xs font-semibold text-indigo-600 hover:underline"
                        >
                          {s.id}
                        </Link>
                        <p className="text-xs text-slate-500">
                          {s.carrierName ?? "No carrier"} · {s.awbNumber ?? "No AWB"}
                        </p>
                      </div>
                      <StatusBadge status={s.internalStatus} />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
