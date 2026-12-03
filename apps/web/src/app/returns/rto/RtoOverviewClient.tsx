"use client";

import { useState } from "react";
import Link from "next/link";
import { ShieldAlert, RefreshCw, AlertTriangle, Truck, MapPin, ArrowRight } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface RtoRecord {
  id: string;
  awbNumber: string;
  orderNumber: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  customerPincode: string;
  ndrReason: string;
  attemptsCount: number;
  codAmount: number;
  riskScore: "LOW" | "MEDIUM" | "HIGH";
  status:
    | "DELIVERY_FAILED_AWAITING_RETRY"
    | "RTO_IN_PROGRESS"
    | "RTO_DELIVERED"
    | "MIXED_DELIVERED_AND_RTO";
  updatedAt: string;
}

const RTO_STATUS_TABS = [
  { id: "all", label: "All RTO Consignments" },
  { id: "DELIVERY_FAILED_AWAITING_RETRY", label: "Delivery Attempt Failed" },
  { id: "RTO_IN_PROGRESS", label: "RTO In Progress" },
  { id: "RTO_DELIVERED", label: "RTO Delivered" },
  { id: "MIXED_DELIVERED_AND_RTO", label: "Mixed Delivered & RTO" },
];

export default function RtoOverviewClient() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const rtoColumns: ColumnDef<RtoRecord>[] = [
    {
      header: "AWB / Waybill",
      accessorKey: "awbNumber",
      cell: (row) => (
        <div className="font-mono text-xs font-semibold text-primary">
          {row.awbNumber}
        </div>
      ),
    },
    {
      header: "Order Ref",
      accessorKey: "orderNumber",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.orderNumber}</span>
      ),
    },
    {
      header: "Channel",
      accessorKey: "channel",
      cell: (row) => (
        <span className="text-xs font-medium text-foreground">
          {row.channel === "AMAZON" ? "Amazon" : row.channel === "FLIPKART" ? "Flipkart" : "Meesho"}
        </span>
      ),
    },
    {
      header: "NDR Reason",
      accessorKey: "ndrReason",
      cell: (row) => (
        <div className="max-w-[200px] truncate text-xs text-foreground font-medium" title={row.ndrReason}>
          {row.ndrReason}
        </div>
      ),
    },
    {
      header: "Pincode",
      accessorKey: "customerPincode",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.customerPincode}</span>
      ),
    },
    {
      header: "Attempts",
      accessorKey: "attemptsCount",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.attemptsCount} / 3</span>
      ),
    },
    {
      header: "COD Value",
      accessorKey: "codAmount",
      cell: (row) => (
        <span className="font-mono text-xs font-medium text-foreground">
          ₹{row.codAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Risk Score",
      accessorKey: "riskScore",
      cell: (row) => {
        const variant = row.riskScore === "HIGH" ? "destructive" : row.riskScore === "MEDIUM" ? "warning" : "success";
        return <StatusBadge status={row.riskScore} variant={variant} />;
      },
    },
    {
      header: "RTO Status",
      accessorKey: "status",
      cell: (row) => {
        const variant =
          row.status === "RTO_DELIVERED"
            ? "success"
            : row.status === "DELIVERY_FAILED_AWAITING_RETRY"
            ? "destructive"
            : "warning";
        return <StatusBadge status={row.status} variant={variant} />;
      },
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Return to Origin (RTO) Intelligence"
          description="Track undelivered shipments, monitor high-risk pincodes, analyze non-delivery reports (NDR), and minimize COD losses."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "After Sales", href: "/returns" },
            { label: "RTO Management" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/returns">
                  View Customer Returns
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                Sync NDR Feeds (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* RTO Risk summary metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Active RTOs"
              value="0"
              description="Awaiting warehouse receipt"
              icon={Truck}
            />
            <StatCard
              title="RTO Rate"
              value="0.0%"
              description="Across all marketplace channels"
              icon={ShieldAlert}
            />
            <StatCard
              title="COD Non-Deliveries"
              value="0"
              description="Customer refused upon delivery"
              icon={AlertTriangle}
            />
            <StatCard
              title="Disputed Freight"
              value="₹0.00"
              description="Reverse courier charges to audit"
              icon={MapPin}
            />
          </div>

          {/* Status Navigation Tabs */}
          <div className="flex border-b border-border overflow-x-auto gap-1">
            {RTO_STATUS_TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "px-3.5 py-2 text-xs font-medium border-b-2 whitespace-nowrap transition-colors",
                  activeTab === tab.id
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Filter Bar */}
          <SearchFilterBar
            searchPlaceholder="Search RTOs by AWB, Order ID, Pincode, or Reason..."
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
            selectedStatus={selectedStatus}
            onStatusChange={setSelectedStatus}
            statusOptions={[
              { value: "DELIVERY_FAILED_AWAITING_RETRY", label: "Delivery Attempt Failed" },
              { value: "RTO_IN_PROGRESS", label: "RTO In Progress" },
              { value: "RTO_DELIVERED", label: "RTO Delivered" },
              { value: "MIXED_DELIVERED_AND_RTO", label: "Mixed Delivered & RTO" },
              { value: "RETURNED_TO_SELLER", label: "Returned to Seller" },
            ]}
          />

          {/* Operational DataTable */}
          <DataTable<RtoRecord>
            columns={rtoColumns}
            data={[]}
            emptyMessage="No Return to Origin (RTO) cases recorded"
            emptyDescription="Failed deliveries and Non-Delivery Reports (NDR) from logistics carriers will appear here in real-time."
          />

          {/* NDR Operational Protection Engine Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                    <ShieldAlert className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <CardTitle>NDR Prevention & Courier Performance Guard</CardTitle>
                    <CardDescription>
                      Automated carrier performance auditing and delivery re-attempt monitoring.
                    </CardDescription>
                  </div>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link href="/fulfilment/shipments">
                    View Outbound Shipments
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Real-Time NDR Tracking</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Customer delivery re-attempt monitoring with automated SMS and WhatsApp verification prompts.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">High-Risk Pincode Profiling</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Detects suspicious Cash-on-Delivery (COD) orders with high cancellation history before dispatch.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Reverse Logistics Tracking</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Audits returned packages until physical check-in and restocking at your primary warehouse facility.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Fake Attempt Detection</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Flags unattempted doorstep visits by delivery personnel and auto-files SLA breach disputes.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
