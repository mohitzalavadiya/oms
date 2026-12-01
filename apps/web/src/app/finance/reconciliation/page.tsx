"use client";

import { useState } from "react";
import Link from "next/link";
import { FileCheck, RefreshCw, AlertCircle, Scale, Clock, CheckCircle2, ArrowRight } from "lucide-react";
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

interface ReconciliationRecord {
  id: string;
  discrepancyNumber: string;
  orderNumber: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  category: "WEIGHT_OVERCHARGE" | "COMMISSION_MISMATCH" | "UNPAID_DELIVERED" | "DISPUTED_PENALTY";
  billedAmount: number;
  expectedAmount: number;
  discrepancyAmount: number;
  status: "OPEN" | "CLAIM_FILED" | "PARTIALLY_CREDITED" | "RESOLVED";
  detectedDate: string;
}

const RECONCILIATION_TABS = [
  { id: "all", label: "All Discrepancies" },
  { id: "unsettled_orders", label: "Unsettled Orders (>15 Days)" },
  { id: "weight_overcharges", label: "Weight Overcharges" },
  { id: "commission_mismatch", label: "Commission Rate Mismatch" },
  { id: "wrong_penalties", label: "Disputed Penalties" },
  { id: "recovered", label: "Recovered / Claim Settled" },
];

export default function ReconciliationPage() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");

  const reconColumns: ColumnDef<ReconciliationRecord>[] = [
    {
      header: "Discrepancy Ref",
      accessorKey: "discrepancyNumber",
      cell: (row) => (
        <div className="font-mono text-xs font-semibold text-primary">
          {row.discrepancyNumber}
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
      header: "Audit Category",
      accessorKey: "category",
      cell: (row) => {
        const labels: Record<string, string> = {
          WEIGHT_OVERCHARGE: "Weight Overcharge",
          COMMISSION_MISMATCH: "Commission Mismatch",
          UNPAID_DELIVERED: "Unpaid Delivered (>15d)",
          DISPUTED_PENALTY: "Disputed Penalty",
        };
        return <span className="text-xs font-medium text-foreground">{labels[row.category] || row.category}</span>;
      },
    },
    {
      header: "Billed Deducted",
      accessorKey: "billedAmount",
      cell: (row) => (
        <span className="font-mono text-xs text-foreground">
          ₹{row.billedAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Contracted / Expected",
      accessorKey: "expectedAmount",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          ₹{row.expectedAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Overcharged Gap",
      accessorKey: "discrepancyAmount",
      cell: (row) => (
        <span className="font-mono text-xs font-semibold text-destructive">
          ₹{row.discrepancyAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Audit Status",
      accessorKey: "status",
      cell: (row) => {
        const variant =
          row.status === "RESOLVED"
            ? "success"
            : row.status === "CLAIM_FILED"
            ? "info"
            : row.status === "PARTIALLY_CREDITED"
            ? "warning"
            : "destructive";
        return <StatusBadge status={row.status.replace(/_/g, " ")} variant={variant} />;
      },
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Payment & Fee Reconciliation"
          description="Audit every order against agreed marketplace rate cards. Identify unremitted orders, weight overcharges, and unwarranted penalty deductions."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Finance", href: "/finance/settlements" },
            { label: "Reconciliation" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/finance/settlements">
                  View Settlements
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                Run Audit Engine (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Discrepancy KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Open Discrepancies"
              value="₹0.00"
              description="0 flagged transactions"
              icon={AlertCircle}
            />
            <StatCard
              title="Weight Overcharges"
              value="₹0.00"
              description="Courier slab overcharge exposure"
              icon={Scale}
            />
            <StatCard
              title="Unpaid Delivered"
              value="0"
              description="Past statutory payout window"
              icon={Clock}
            />
            <StatCard
              title="Claims Recovered"
              value="₹0.00"
              description="Reimbursed by channels"
              icon={CheckCircle2}
            />
          </div>

          {/* Status Navigation Tabs */}
          <div className="flex border-b border-border overflow-x-auto gap-1">
            {RECONCILIATION_TABS.map((tab) => (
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
            searchPlaceholder="Search discrepancies by Order ID, Settlement ID, or Claim Number..."
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
            statusOptions={[
              { value: "all", label: "All Audit Statuses" },
              { value: "open", label: "Open Discrepancy" },
              { value: "claim_filed", label: "Ticket Filed on Channel" },
              { value: "partially_credited", label: "Partially Credited" },
              { value: "resolved", label: "Resolved & Closed" },
            ]}
          />

          {/* Operational DataTable */}
          <DataTable<ReconciliationRecord>
            columns={reconColumns}
            data={[]}
            emptyMessage="No reconciliation discrepancies found"
            emptyDescription="The 3-way reconciliation engine compares marketplace remittance statements against your order ledger and carrier weight logs automatically."
          />

          {/* 3-Way Reconciliation Engine Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                    <FileCheck className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <CardTitle>Automated 3-Way Audit Engine</CardTitle>
                    <CardDescription>
                      Continuous validation across Marketplace Settlement Files, Courier Scans, and OMS Order Ledgers.
                    </CardDescription>
                  </div>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link href="/orders">
                    Check Orders Ledger
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Unsettled Delivery Audit</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Identifies delivered orders that have not received corresponding remittance after 15 calendar days.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Volumetric Weight Verification</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Compares your warehouse packing dimensions against courier billed dead/volumetric slab weight.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Commission Rate Card Validation</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Calculates expected channel fees per category and flags commission overcharges on every line item.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Dispute Ticket Generation</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Exports pre-formatted dispute evidence packets ready for direct upload to Amazon Seller Support or Flipkart Partner.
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
