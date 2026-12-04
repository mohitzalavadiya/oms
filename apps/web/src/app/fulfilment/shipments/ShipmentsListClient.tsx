"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SerializedShipmentSummary } from "@/lib/fulfilment/serializers";
import { CheckCircle2, ClipboardList, Package, Truck } from "lucide-react";

interface ShipmentsListClientProps {
  shipments: SerializedShipmentSummary[];
}

type ShipmentTab = "ALL" | "PACKING" | "READY" | "TRANSIT" | "DELIVERED_OR_RTO";

export default function ShipmentsListClient({
  shipments,
}: ShipmentsListClientProps) {
  const [tab, setTab] = useState<ShipmentTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const filteredShipments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shipments.filter((s) => {
      if (selectedStatus !== "all" && s.internalStatus !== selectedStatus) {
        return false;
      }
      if (tab === "PACKING") {
        if (s.internalStatus !== "PENDING" && s.internalStatus !== "PARTIALLY_PACKED" && s.internalStatus !== "PACKED") {
          return false;
        }
      } else if (tab === "READY") {
        if (s.internalStatus !== "READY_TO_DISPATCH" && s.internalStatus !== "PARTIALLY_DISPATCHED") {
          return false;
        }
      } else if (tab === "TRANSIT") {
        if (
          s.internalStatus !== "DISPATCHED" &&
          s.internalStatus !== "PARTIALLY_HANDED_OVER" &&
          s.internalStatus !== "IN_TRANSIT" &&
          s.internalStatus !== "DELIVERY_FAILED_AWAITING_RETRY"
        ) {
          return false;
        }
      } else if (tab === "DELIVERED_OR_RTO") {
        if (
          s.internalStatus !== "DELIVERED" &&
          s.internalStatus !== "PARTIALLY_DELIVERED" &&
          s.internalStatus !== "RTO_IN_PROGRESS" &&
          s.internalStatus !== "RTO_DELIVERED" &&
          s.internalStatus !== "MIXED_DELIVERED_AND_RTO"
        ) {
          return false;
        }
      }

      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        s.orderId.toLowerCase().includes(q) ||
        (s.awbNumber ?? "").toLowerCase().includes(q) ||
        (s.carrierName ?? "").toLowerCase().includes(q)
      );
    });
  }, [shipments, tab, searchQuery, selectedStatus]);

  const readyCount = shipments.filter((s) => s.isReady).length;
  const inTransitCount = shipments.filter(
    (s) =>
      s.internalStatus === "DISPATCHED" ||
      s.internalStatus === "PARTIALLY_HANDED_OVER" ||
      s.internalStatus === "IN_TRANSIT" ||
      s.internalStatus === "DELIVERY_FAILED_AWAITING_RETRY"
  ).length;
  const packingCount = shipments.filter(
    (s) =>
      s.internalStatus === "PENDING" ||
      s.internalStatus === "PARTIALLY_PACKED" ||
      s.internalStatus === "PACKED"
  ).length;

  const columns: DataTableColumn<SerializedShipmentSummary>[] = [
    {
      id: "id",
      header: "Shipment",
      cell: (item) => (
        <div>
          <Link
            href={`/fulfilment/shipments/${item.id}`}
            className="font-mono text-xs font-semibold text-slate-900 hover:text-indigo-600 hover:underline"
          >
            {item.id}
          </Link>
          <p className="text-xs text-slate-500">
            Order:{" "}
            <Link
              href={`/orders/${item.orderId}`}
              className="font-mono hover:underline"
            >
              {item.orderId.slice(0, 10)}…
            </Link>
          </p>
        </div>
      ),
    },
    {
      id: "carrier",
      header: "Carrier / AWB",
      cell: (row) => (
        <div className="text-xs">
          <p className="font-medium text-slate-800">{row.carrierName ?? "—"}</p>
          <p className="font-mono text-slate-500">{row.awbNumber ?? "No AWB"}</p>
        </div>
      ),
    },
    {
      id: "readiness",
      header: "F.8 Readiness",
      cell: (row) => (
        <Badge variant={row.isReady ? "default" : "secondary"}>
          {row.isReady ? `READY (v${row.readyVersion})` : "NOT READY"}
        </Badge>
      ),
    },
    {
      id: "status",
      header: "Internal Status",
      cell: (row) => <StatusBadge status={row.internalStatus} />,
    },
    {
      id: "handover",
      header: "Handover",
      cell: (row) => <StatusBadge status={row.handoverStatus} />,
    },
    {
      id: "action",
      header: "Action",
      cell: (item) => (
        <Button variant="outline" size="sm" asChild>
          <Link href={`/fulfilment/shipments/${item.id}`}>Manage</Link>
        </Button>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Workspace Shipments"
          description="Allocate items, pack units, mark explicit readiness, dispatch, and record delivery/RTO events."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href="/fulfilment/picklists">
                <ClipboardList className="mr-1.5 h-4 w-4" />
                View Picklists
              </Link>
            </Button>
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            title="Total Shipments"
            value={shipments.length}
            description="Workspace shipments"
            icon={Truck}
          />
          <StatCard
            title="Packing Queue"
            value={packingCount}
            description="Pending / Partially Packed / Packed"
            icon={Package}
          />
          <StatCard
            title="Explicitly Ready"
            value={readyCount}
            description="F.8 readiness validated"
            icon={CheckCircle2}
          />
          <StatCard
            title="Dispatched / In Transit"
            value={inTransitCount}
            description="Active carrier custody"
            icon={Truck}
          />
        </div>

        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Tabs value={tab} onValueChange={(v) => setTab(v as ShipmentTab)}>
              <TabsList>
                <TabsTrigger value="ALL">All ({shipments.length})</TabsTrigger>
                <TabsTrigger value="PACKING">Packing</TabsTrigger>
                <TabsTrigger value="READY">Ready</TabsTrigger>
                <TabsTrigger value="TRANSIT">In Transit</TabsTrigger>
                <TabsTrigger value="DELIVERED_OR_RTO">
                  Delivered / RTO
                </TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="w-full sm:w-96">
              <SearchFilterBar
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                selectedStatus={selectedStatus}
                onStatusChange={setSelectedStatus}
                statusOptions={[
                  { value: "PENDING", label: "Pending" },
                  { value: "PARTIALLY_PACKED", label: "Partially Packed" },
                  { value: "PACKED", label: "Packed" },
                  { value: "READY_TO_DISPATCH", label: "Ready to Dispatch" },
                  { value: "DISPATCHED", label: "Dispatched" },
                  { value: "IN_TRANSIT", label: "In Transit" },
                  { value: "DELIVERED", label: "Delivered" },
                  { value: "RTO_IN_PROGRESS", label: "RTO In Progress" },
                  { value: "RTO_DELIVERED", label: "RTO Delivered" },
                ]}
                searchPlaceholder="Search shipment ID, order ID, AWB..."
              />
            </div>
          </div>

          {filteredShipments.length === 0 ? (
            <EmptyState
              icon={Truck}
              title={
                shipments.length === 0
                  ? "No shipments created yet"
                  : "No matching shipments"
              }
              description={
                shipments.length === 0
                  ? "Open an order in /orders to reserve inventory and create your first shipment."
                  : "Try adjusting your filter tab or search query."
              }
              action={
                shipments.length === 0 ? (
                  <Button size="sm" asChild>
                    <Link href="/orders">Go to Orders</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              columns={columns}
              data={filteredShipments}
              keyExtractor={(row) => row.id}
            />
          )}
        </div>
      </ContentContainer>
    </AppShell>
  );
}
