"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { StatCard } from "@/components/shared/StatCard";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { Button } from "@/components/ui/button";
import { initiateRtoAction, recordRtoReceivedAction } from "@/actions/shipments";
import type {
  SerializedCustodySummary,
  SerializedShipmentSummary,
} from "@/lib/fulfilment/serializers";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  PackageCheck,
  RotateCcw,
  Truck,
} from "lucide-react";

interface RtoOverviewClientProps {
  shipments: SerializedShipmentSummary[];
  custodyByShipmentId: Record<string, SerializedCustodySummary>;
}

export default function RtoOverviewClient({
  shipments,
  custodyByShipmentId,
}: RtoOverviewClientProps) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const filteredShipments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shipments.filter((s) => {
      if (selectedStatus !== "all" && s.internalStatus !== selectedStatus) {
        return false;
      }
      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        (s.awbNumber ?? "").toLowerCase().includes(q) ||
        (s.carrierName ?? "").toLowerCase().includes(q)
      );
    });
  }, [shipments, searchQuery, selectedStatus]);

  const rtoInProgressCount = shipments.filter(
    (s) =>
      s.internalStatus === "RTO_IN_PROGRESS" ||
      s.internalStatus === "MIXED_DELIVERED_AND_RTO"
  ).length;
  const rtoDeliveredCount = shipments.filter(
    (s) => s.internalStatus === "RTO_DELIVERED"
  ).length;
  const deliveryFailedCount = shipments.filter(
    (s) => s.internalStatus === "DELIVERY_FAILED_AWAITING_RETRY"
  ).length;

  async function handleQuickInitiateRto(shipment: SerializedShipmentSummary) {
    const custody = custodyByShipmentId[shipment.id];
    const target = custody?.items.find(
      (i) => i.deliveryFailedQty > 0 || i.inTransitQty > 0
    );
    if (!target || busyId) return;

    const sourceState =
      target.deliveryFailedQty > 0 ? "FAILED" : "IN_TRANSIT";
    const qty =
      sourceState === "FAILED"
        ? target.deliveryFailedQty
        : target.inTransitQty;

    setFeedback(null);
    setBusyId(shipment.id);
    try {
      const res = await initiateRtoAction({
        shipmentId: shipment.id,
        shipmentItemId: target.shipmentItemId,
        eventId: `ui_rto_init_${Date.now()}`,
        qty,
        sourceState,
        reason: "Initiated from RTO operations view",
      });
      if (!res.success) {
        setFeedback({ type: "error", text: res.error ?? "Failed to initiate RTO." });
        return;
      }
      setFeedback({ type: "success", text: res.message ?? "RTO initiated." });
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleQuickRecordRtoReceived(shipment: SerializedShipmentSummary) {
    const custody = custodyByShipmentId[shipment.id];
    const target = custody?.items.find((i) => i.rtoInProgressQty > 0);
    if (!target || busyId) return;

    setFeedback(null);
    setBusyId(shipment.id);
    try {
      const res = await recordRtoReceivedAction({
        shipmentId: shipment.id,
        shipmentItemId: target.shipmentItemId,
        eventId: `ui_rto_recv_${Date.now()}`,
        qty: target.rtoInProgressQty,
        reason: "Received at warehouse from RTO operations view",
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to record RTO receipt.",
        });
        return;
      }
      setFeedback({ type: "success", text: res.message ?? "RTO receipt recorded." });
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="RTO Operations"
          description="Monitor delivery-failed and in-transit shipments, initiate Return-to-Origin (RTO), and record RTO warehouse receipts."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href="/fulfilment/shipments">
                <Truck className="mr-1.5 h-4 w-4" />
                All Shipments
              </Link>
            </Button>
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

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard
            title="Delivery Failed"
            value={deliveryFailedCount}
            description="Awaiting retry or RTO initiation"
            icon={AlertTriangle}
          />
          <StatCard
            title="RTO In Progress"
            value={rtoInProgressCount}
            description="Returning from carrier"
            icon={RotateCcw}
          />
          <StatCard
            title="RTO Received"
            value={rtoDeliveredCount}
            description="Returned to seller warehouse"
            icon={PackageCheck}
          />
        </div>

        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <SearchFilterBar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            selectedStatus={selectedStatus}
            onStatusChange={setSelectedStatus}
            statusOptions={[
              { value: "DELIVERY_FAILED_AWAITING_RETRY", label: "Delivery Failed" },
              { value: "IN_TRANSIT", label: "In Transit" },
              { value: "RTO_IN_PROGRESS", label: "RTO In Progress" },
              { value: "RTO_DELIVERED", label: "RTO Delivered" },
              { value: "MIXED_DELIVERED_AND_RTO", label: "Mixed Delivered & RTO" },
            ]}
            searchPlaceholder="Search shipment ID, carrier, AWB..."
          />
          {filteredShipments.length === 0 ? (
            <EmptyState
              icon={RotateCcw}
              title="No active transit or RTO shipments"
              description="Dispatched, failed-delivery, and RTO shipments appear here once shipments enter carrier custody."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Shipment</th>
                    <th className="py-2 pr-3">Carrier / AWB</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">RTO / Failed Qty</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredShipments.map((s) => {
                    const custody = custodyByShipmentId[s.id];
                    const failedQty =
                      custody?.items.reduce((a, b) => a + b.deliveryFailedQty, 0) ?? 0;
                    const transitQty =
                      custody?.items.reduce((a, b) => a + b.inTransitQty, 0) ?? 0;
                    const rtoProgQty =
                      custody?.items.reduce((a, b) => a + b.rtoInProgressQty, 0) ?? 0;
                    const rtoRecvQty =
                      custody?.items.reduce((a, b) => a + b.rtoReceivedQty, 0) ?? 0;
                    return (
                      <tr key={s.id}>
                        <td className="py-3 pr-3">
                          <Link
                            href={`/fulfilment/shipments/${s.id}`}
                            className="font-mono font-semibold text-indigo-600 hover:underline"
                          >
                            {s.id}
                          </Link>
                        </td>
                        <td className="py-3 pr-3">
                          {s.carrierName ?? "—"} · {s.awbNumber ?? "No AWB"}
                        </td>
                        <td className="py-3 pr-3">
                          <StatusBadge status={s.internalStatus} />
                        </td>
                        <td className="py-3 pr-3">
                          Failed: {failedQty} · Transit: {transitQty} · RTO Prog:{" "}
                          {rtoProgQty} · RTO Recv: {rtoRecvQty}
                        </td>
                        <td className="py-3">
                          <div className="flex flex-wrap gap-2">
                            {(failedQty > 0 || transitQty > 0) && (
                              <Button
                                size="sm"
                                variant="destructive"
                                disabled={busyId !== null}
                                onClick={() => handleQuickInitiateRto(s)}
                              >
                                Initiate RTO
                              </Button>
                            )}
                            {rtoProgQty > 0 && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyId !== null}
                                onClick={() => handleQuickRecordRtoReceived(s)}
                              >
                                Record RTO Received
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" asChild>
                              <Link href={`/fulfilment/shipments/${s.id}`}>
                                Details
                              </Link>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </ContentContainer>
    </AppShell>
  );
}
