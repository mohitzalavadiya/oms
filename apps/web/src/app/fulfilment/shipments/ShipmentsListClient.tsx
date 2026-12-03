"use client";

import { useState } from "react";
import Link from "next/link";
import { Truck, Printer } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface ShipmentRecord {
  id: string;
  awbNumber: string;
  courierPartner: string;
  orderNumber: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  destinationCity: string;
  status: string;
  manifestDate: string;
  estimatedDelivery: string;
}

const SHIPMENT_STATUS_TABS = [
  { id: "all", label: "All Shipments" },
  { id: "PENDING", label: "Pending" },
  { id: "PACKED", label: "Packed" },
  { id: "READY_TO_DISPATCH", label: "Ready to Dispatch" },
  { id: "IN_TRANSIT", label: "In Transit" },
  { id: "DELIVERED", label: "Delivered" },
  { id: "RTO_IN_PROGRESS", label: "RTO In Progress" },
];

export default function ShipmentsListClient() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [shipments] = useState<ShipmentRecord[]>([]);

  const columns: DataTableColumn<ShipmentRecord>[] = [
    {
      id: "awbNumber",
      header: "AWB / Tracking ID",
      cell: (item) => (
        <div>
          <Link
            href={`/fulfilment/shipments/${item.id}`}
            className="font-mono text-xs font-semibold text-primary hover:underline block"
          >
            {item.awbNumber}
          </Link>
          <span className="text-[11px] text-muted-foreground block">
            {item.courierPartner}
          </span>
        </div>
      ),
    },
    {
      id: "orderNumber",
      header: "Order ID",
      cell: (item) => (
        <span className="font-mono text-xs text-foreground">
          {item.orderNumber}
        </span>
      ),
    },
    {
      id: "channel",
      header: "Channel",
      cell: (item) => (
        <Badge variant="outline" className="text-[10px] uppercase font-mono px-1">
          {item.channel}
        </Badge>
      ),
    },
    {
      id: "destinationCity",
      header: "Destination",
      cell: (item) => (
        <span className="text-xs text-foreground">
          {item.destinationCity}
        </span>
      ),
    },
    {
      id: "status",
      header: "Logistics Status",
      cell: (item) => <StatusBadge status={item.status} />,
    },
    {
      id: "manifestDate",
      header: "Manifested",
      cell: (item) => (
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {item.manifestDate}
        </span>
      ),
    },
    {
      id: "estimatedDelivery",
      header: "SLA Delivery",
      cell: (item) => (
        <span className="text-xs text-muted-foreground font-mono">
          {item.estimatedDelivery}
        </span>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <PageHeader
          title="Shipments & Logistics"
          description="Track airway bill (AWB) generation, carrier pickup manifests, and end-to-end package transit."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Logistics Active
            </Badge>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled className="h-8 text-xs border-border">
                <Printer className="mr-1.5 size-3.5 text-muted-foreground" />
                Batch Print
              </Button>
              <Button size="sm" variant="outline" disabled className="h-8 text-xs border-border">
                <Truck className="mr-1.5 size-3.5 text-muted-foreground" />
                Generate Manifest
              </Button>
            </div>
          }
        />

        {/* Status navigation tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {SHIPMENT_STATUS_TABS.map((tab) => (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className="rounded-sm text-xs py-1 px-2.5 font-medium"
                >
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        {/* Filter bar */}
        <SearchFilterBar
          searchPlaceholder="Search shipments by AWB, Order ID, or Courier..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          selectedChannel={selectedChannel}
          onChannelChange={setSelectedChannel}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          statusOptions={[
            { value: "PENDING", label: "Pending" },
            { value: "PARTIALLY_PACKED", label: "Partially Packed" },
            { value: "PACKED", label: "Packed" },
            { value: "READY_TO_DISPATCH", label: "Ready to Dispatch" },
            { value: "DISPATCHED", label: "Dispatched" },
            { value: "IN_TRANSIT", label: "In Transit" },
            { value: "DELIVERY_FAILED_AWAITING_RETRY", label: "Delivery Failed (Retry)" },
            { value: "DELIVERED", label: "Delivered" },
            { value: "RTO_IN_PROGRESS", label: "RTO In Progress" },
            { value: "RTO_DELIVERED", label: "RTO Delivered" },
            { value: "CANCELLED", label: "Cancelled" },
          ]}
        />

        {/* Operational DataTable */}
        <DataTable
          columns={columns}
          data={shipments}
          keyExtractor={(item) => item.id}
          emptyTitle="No shipments generated yet"
          emptyDescription="Shipments will automatically generate tracking records once orders are packed and carrier shipping labels or marketplace pick-up manifests are created."
        />
      </ContentContainer>
    </AppShell>
  );
}
