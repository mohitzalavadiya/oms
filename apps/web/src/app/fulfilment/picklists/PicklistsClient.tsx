"use client";

import { useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ClipboardList,
  Plus,
  Clock,
  CheckCircle2,
  Barcode,
  Truck,
} from "lucide-react";

interface PicklistRecord {
  id: string;
  picklistNumber: string;
  zone: string;
  orderCount: number;
  itemCount: number;
  assignedPicker: string;
  createdAt: string;
  status: string;
}

export default function PicklistsClient() {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusTab, setStatusTab] = useState("all");
  const [picklists] = useState<PicklistRecord[]>([]);

  const STATUS_TABS = [
    { value: "all", label: "All Picklists", count: 0 },
    { value: "draft", label: "Draft Batches", count: 0 },
    { value: "picking", label: "In Progress", count: 0 },
    { value: "completed", label: "Picked & Packed", count: 0 },
  ];

  const columns: DataTableColumn<PicklistRecord>[] = [
    {
      id: "picklistNumber",
      header: "Picklist ID",
      cell: (item) => (
        <span className="font-mono text-xs font-semibold text-primary">
          {item.picklistNumber}
        </span>
      ),
    },
    {
      id: "zone",
      header: "Warehouse Zone",
      cell: (item) => (
        <span className="font-mono text-xs text-foreground bg-muted/60 px-1.5 py-0.5 rounded-sm border">
          {item.zone}
        </span>
      ),
    },
    {
      id: "orderCount",
      header: "Orders",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums text-foreground font-medium">
          {item.orderCount} orders
        </span>
      ),
    },
    {
      id: "itemCount",
      header: "Items to Pick",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums text-foreground font-semibold">
          {item.itemCount} units
        </span>
      ),
    },
    {
      id: "assignedPicker",
      header: "Assigned Staff",
      cell: (item) => (
        <span className="text-xs text-muted-foreground">
          {item.assignedPicker}
        </span>
      ),
    },
    {
      id: "createdAt",
      header: "Generated",
      cell: (item) => (
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {item.createdAt}
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (item) => <StatusBadge status={item.status} />,
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <PageHeader
          title="Picklists"
          description="Group confirmed multi-channel orders into optimized warehouse item picking batches."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Wave Picking Active
            </Badge>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                asChild
                className="h-8 text-xs border-border"
              >
                <Link href="/fulfilment/shipments">
                  <Truck className="size-3.5 mr-1 text-muted-foreground" />
                  View Shipments
                </Link>
              </Button>
              <Button
                size="sm"
                className="bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs font-medium gap-1.5 shadow-xs"
                disabled
              >
                <Plus className="size-3.5" />
                <span>Generate Picklist</span>
              </Button>
            </div>
          }
        />

        {/* Operational Picking Metrics (0 Data) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard
            title="Active Batches"
            value="0"
            change="Pending warehouse picking"
            trend="neutral"
            icon={<ClipboardList className="size-3.5" />}
            description="Open picklists"
          />
          <StatCard
            title="Items to Pick"
            value="0"
            change="Across confirmed orders"
            trend="neutral"
            icon={<Barcode className="size-3.5" />}
            description="Aggregated SKU units"
          />
          <StatCard
            title="Picking Complete"
            value="0"
            change="Ready for packing station"
            trend="neutral"
            icon={<CheckCircle2 className="size-3.5" />}
            description="Verified items"
          />
          <StatCard
            title="SLA Risk"
            value="0"
            change="Dispatch cut-off compliance"
            trend="neutral"
            icon={<Clock className="size-3.5" />}
            description="Urgent batches"
          />
        </div>

        {/* Search Toolbar */}
        <SearchFilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          placeholder="Search picklists by Batch ID, Picker Name, or Assigned Zone..."
        />

        {/* Status Tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={statusTab} onValueChange={setStatusTab} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {STATUS_TABS.map((tab) => (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="rounded-sm text-xs py-1 px-2.5 font-medium"
                >
                  <span>{tab.label}</span>
                  <span className="ml-1 text-[10px] text-muted-foreground font-mono">
                    ({tab.count})
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        {/* Operational DataTable */}
        <DataTable
          columns={columns}
          data={picklists}
          keyExtractor={(item) => item.id}
          emptyTitle="No picklist batches found"
          emptyDescription="Consolidate dozens of individual confirmed orders into a single aggregated picklist sorted by SKU or bin location. Barcode scanning ensures 100% packing accuracy."
        />
      </ContentContainer>
    </AppShell>
  );
}
