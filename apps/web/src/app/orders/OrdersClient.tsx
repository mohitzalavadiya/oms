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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  ShoppingCart,
  Download,
  RefreshCw,
  Clock,
  Truck,
  RotateCcw,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";

interface OrderRecord {
  id: string;
  orderNumber: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  customerName: string;
  destination: string;
  itemsSummary: string;
  totalAmount: number;
  paymentMethod: "PREPAID" | "COD";
  status: string;
  createdAt: string;
  slaStatus: string;
}

export default function OrdersClient() {
  const [searchQuery, setSearchQuery] = useState("");
  const [channel, setChannel] = useState("all");
  const [statusTab, setStatusTab] = useState("all");
  const [orders] = useState<OrderRecord[]>([]);

  const ORDER_STATUS_TABS = [
    { value: "all", label: "All Orders", count: 0 },
    { value: "PENDING", label: "Pending", count: 0 },
    { value: "CONFIRMED", label: "Confirmed", count: 0 },
    { value: "PROCESSING", label: "Processing", count: 0 },
    { value: "PACKED", label: "Packed", count: 0 },
    { value: "SHIPPED", label: "Shipped", count: 0 },
    { value: "DELIVERED", label: "Delivered", count: 0 },
    { value: "CANCELLED", label: "Cancelled", count: 0 },
    { value: "RTO", label: "RTO", count: 0 },
  ];

  const columns: DataTableColumn<OrderRecord>[] = [
    {
      id: "orderNumber",
      header: "Order ID",
      cell: (item) => (
        <div className="space-y-0.5">
          <Link
            href={`/orders/${item.id}`}
            className="font-mono text-xs font-semibold text-primary hover:underline"
          >
            {item.orderNumber}
          </Link>
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center text-[10px] font-medium uppercase px-1 rounded-xs border",
                item.channel === "AMAZON" && "bg-amber-50 text-amber-800 border-amber-200",
                item.channel === "FLIPKART" && "bg-blue-50 text-blue-800 border-blue-200",
                item.channel === "MEESHO" && "bg-rose-50 text-rose-800 border-rose-200"
              )}
            >
              {item.channel}
            </span>
          </div>
        </div>
      ),
    },
    {
      id: "customer",
      header: "Customer",
      cell: (item) => (
        <div>
          <span className="font-medium text-foreground block">{item.customerName}</span>
          <span className="text-[11px] text-muted-foreground block">{item.destination}</span>
        </div>
      ),
    },
    {
      id: "itemsSummary",
      header: "Items",
      accessorKey: "itemsSummary",
    },
    {
      id: "totalAmount",
      header: "Total Amount",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums font-semibold text-foreground">
          ₹{item.totalAmount.toLocaleString("en-IN")}
        </span>
      ),
    },
    {
      id: "paymentMethod",
      header: "Payment",
      cell: (item) => (
        <Badge
          variant="outline"
          className={cn(
            "text-[10px] font-mono",
            item.paymentMethod === "COD"
              ? "border-amber-200 bg-amber-50 text-amber-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          )}
        >
          {item.paymentMethod}
        </Badge>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (item) => <StatusBadge status={item.status} />,
    },
    {
      id: "slaStatus",
      header: "Dispatch SLA",
      cell: (item) => (
        <span className="text-[11px] text-muted-foreground font-mono">
          {item.slaStatus}
        </span>
      ),
    },
    {
      id: "createdAt",
      header: "Date Ingested",
      cell: (item) => (
        <span className="text-[11px] text-muted-foreground">
          {item.createdAt}
        </span>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <PageHeader
          title="Orders"
          description="Unified multi-channel order ingestion, verification, and dispatch lifecycle."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              State Machine Active
            </Badge>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs border-border cursor-pointer"
                disabled
              >
                <Download className="size-3.5 mr-1 text-muted-foreground" />
                Export CSV
              </Button>
              <Button
                size="sm"
                asChild
                className="bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs font-medium gap-1.5 shadow-xs"
              >
                <Link href="/integrations">
                  <RefreshCw className="size-3.5 mr-1" />
                  <span>Sync Channels</span>
                </Link>
              </Button>
            </div>
          }
        />

        {/* Operational Status Metrics (Strictly 0 Data, Non-Fabricated) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard
            title="Total Ingested"
            value="0"
            change="All channels"
            trend="neutral"
            icon={<ShoppingCart className="size-3.5" />}
            description="Lifetime ingested orders"
          />
          <StatCard
            title="Awaiting Packing"
            value="0"
            change="Within SLA cut-off"
            trend="neutral"
            icon={<Clock className="size-3.5" />}
            description="Pending batch generation"
          />
          <StatCard
            title="In Transit"
            value="0"
            change="Active courier AWBs"
            trend="neutral"
            icon={<Truck className="size-3.5" />}
            description="Dispatched shipments"
          />
          <StatCard
            title="RTO / Returns"
            value="0"
            change="Reverse logistics"
            trend="neutral"
            icon={<RotateCcw className="size-3.5" />}
            description="Returned to origin"
          />
        </div>

        {/* Search, Filter & Channel Selector */}
        <SearchFilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          placeholder="Search by Order ID, Customer Name, SKU, or Tracking AWB..."
          channelValue={channel}
          onChannelChange={setChannel}
        />

        {/* Order Lifecycle Status Filter Tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={statusTab} onValueChange={setStatusTab} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {ORDER_STATUS_TABS.map((tab) => (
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
          data={orders}
          keyExtractor={(item) => item.id}
          emptyTitle="No orders found"
          emptyDescription="No orders have been ingested for this workspace yet. Connect your Amazon, Flipkart, or Meesho seller accounts in Integrations to begin automated synchronization."
        />

        {/* Channel Ingestion Architecture Information */}
        <Card className="rounded-2xl border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs">
          <CardContent className="p-0 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border/60 pb-2.5">
              <div className="flex items-center gap-2">
                <div className="size-6 rounded-sm bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <CheckCircle2 className="size-3.5" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">
                    Multi-Channel Ingestion Pipeline Ready
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    Supported Indian Marketplaces: Amazon, Flipkart, Meesho
                  </p>
                </div>
              </div>
              <Link
                href="/integrations"
                className="text-xs text-primary hover:underline font-medium inline-flex items-center gap-1"
              >
                Configure Marketplace Credentials
                <ExternalLink className="size-3" />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs text-muted-foreground">
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Automated Sync Intervals</span>
                <span>Scheduled background sync ingests newly placed orders every 15 minutes.</span>
              </div>
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">COD Verification</span>
                <span>Pre-dispatch risk profiling and pincode deliverability rules for Indian couriers.</span>
              </div>
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Inventory Reservation</span>
                <span>Instant stock hold upon order confirmation to eliminate marketplace overselling.</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </ContentContainer>
    </AppShell>
  );
}
