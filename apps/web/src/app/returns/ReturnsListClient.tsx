"use client";

import { useState } from "react";
import Link from "next/link";
import { RotateCcw, ShieldAlert } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface ReturnRecord {
  id: string;
  returnNumber: string;
  orderNumber: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  sku: string;
  productTitle: string;
  returnReason: string;
  returnAwb: string;
  qcStatus: string;
  createdAt: string;
}

const RETURN_STATUS_TABS = [
  { id: "all", label: "All Returns" },
  { id: "PENDING", label: "Requested" },
  { id: "IN_TRANSIT", label: "In Transit" },
  { id: "RETURNED_TO_SELLER", label: "Received" },
  { id: "RESOLVED", label: "QC Inspected" },
  { id: "OPEN", label: "Shortage / Disputed" },
];

export default function ReturnsListClient() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [returns] = useState<ReturnRecord[]>([]);

  const columns: DataTableColumn<ReturnRecord>[] = [
    {
      id: "returnNumber",
      header: "Return ID / Order",
      cell: (item) => (
        <div>
          <span className="font-mono text-xs font-semibold text-primary block">
            {item.returnNumber}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground block">
            Order: {item.orderNumber}
          </span>
        </div>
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
      id: "sku",
      header: "Returned Item",
      cell: (item) => (
        <div>
          <span className="font-mono text-xs font-semibold text-foreground block">
            {item.sku}
          </span>
          <span className="text-[11px] text-muted-foreground block truncate max-w-xs">
            {item.productTitle}
          </span>
        </div>
      ),
    },
    {
      id: "returnReason",
      header: "Customer Reason",
      cell: (item) => (
        <span className="text-xs text-muted-foreground">
          {item.returnReason}
        </span>
      ),
    },
    {
      id: "returnAwb",
      header: "Reverse AWB",
      cell: (item) => (
        <span className="font-mono text-xs text-foreground">
          {item.returnAwb}
        </span>
      ),
    },
    {
      id: "qcStatus",
      header: "QC Status",
      cell: (item) => <StatusBadge status={item.qcStatus} />,
    },
    {
      id: "createdAt",
      header: "Requested Date",
      cell: (item) => (
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {item.createdAt}
        </span>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <PageHeader
          title="Returns & Reverse Logistics"
          description="Monitor customer-initiated returns across Amazon, Flipkart, and Meesho with QC grading."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Reverse Flow Active
            </Badge>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild className="h-8 text-xs border-border">
                <Link href="/returns/rto">
                  <ShieldAlert className="mr-1.5 size-3.5 text-amber-600" />
                  RTO Protection
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="h-8 text-xs border-border">
                <RotateCcw className="mr-1.5 size-3.5 text-muted-foreground" />
                Scan Return
              </Button>
            </div>
          }
        />

        {/* Status navigation tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {RETURN_STATUS_TABS.map((tab) => (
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

        {/* Search and filter bar */}
        <SearchFilterBar
          searchPlaceholder="Search returns by Return ID, Order ID, AWB, or SKU..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          selectedChannel={selectedChannel}
          onChannelChange={setSelectedChannel}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          statusOptions={[
            { value: "PENDING", label: "Pending Inspection" },
            { value: "IN_TRANSIT", label: "In Reverse Transit" },
            { value: "RETURNED_TO_SELLER", label: "Returned to Seller" },
            { value: "RESOLVED", label: "Resolved" },
            { value: "OPEN", label: "Discrepancy Open" },
            { value: "CANCELLED", label: "Cancelled" },
          ]}
        />

        {/* Operational DataTable */}
        <DataTable
          columns={columns}
          data={returns}
          keyExtractor={(item) => item.id}
          emptyTitle="No customer returns recorded"
          emptyDescription="Customer return requests and reverse pickups will sync automatically from Amazon, Flipkart, and Meesho reverse logistics."
        />
      </ContentContainer>
    </AppShell>
  );
}
