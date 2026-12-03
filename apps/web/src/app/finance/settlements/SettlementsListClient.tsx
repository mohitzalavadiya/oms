"use client";

import { useState } from "react";
import Link from "next/link";
import { Landmark, Download, FileText, ArrowRight, DollarSign, Clock, ShieldCheck, Receipt } from "lucide-react";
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

interface SettlementRecord {
  id: string;
  settlementNumber: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  periodStart: string;
  periodEnd: string;
  bankUtr: string;
  grossSales: number;
  marketplaceFees: number;
  taxDeductions: number;
  netPayout: number;
  status: "COMPLETED" | "PROCESSING" | "PENDING" | "FAILED";
  depositDate: string;
}

const SETTLEMENT_TABS = [
  { id: "all", label: "All Payouts" },
  { id: "COMPLETED", label: "Deposited to Bank" },
  { id: "PENDING", label: "Upcoming / Scheduled" },
  { id: "PROCESSING", label: "Processing / In Escrow" },
  { id: "FAILED", label: "Fee Discrepancy Found" },
];

export default function SettlementsListClient() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const settlementColumns: ColumnDef<SettlementRecord>[] = [
    {
      header: "Settlement ID",
      accessorKey: "settlementNumber",
      cell: (row) => (
        <div className="font-mono text-xs font-semibold text-primary">
          {row.settlementNumber}
        </div>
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
      header: "Cycle Period",
      accessorKey: "periodStart",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.periodStart} → {row.periodEnd}
        </span>
      ),
    },
    {
      header: "Bank UTR",
      accessorKey: "bankUtr",
      cell: (row) => (
        <span className="font-mono text-xs text-foreground font-medium">{row.bankUtr || "Pending"}</span>
      ),
    },
    {
      header: "Gross Sales",
      accessorKey: "grossSales",
      cell: (row) => (
        <span className="font-mono text-xs text-foreground">
          ₹{row.grossSales.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Deductions",
      accessorKey: "marketplaceFees",
      cell: (row) => (
        <span className="font-mono text-xs text-destructive">
          -₹{row.marketplaceFees.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "TCS / TDS",
      accessorKey: "taxDeductions",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          -₹{row.taxDeductions.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Net Disbursed",
      accessorKey: "netPayout",
      cell: (row) => (
        <span className="font-mono text-xs font-semibold text-emerald-600">
          ₹{row.netPayout.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      header: "Status",
      accessorKey: "status",
      cell: (row) => {
        const variant =
          row.status === "COMPLETED"
            ? "success"
            : row.status === "FAILED"
            ? "destructive"
            : row.status === "PROCESSING"
            ? "info"
            : "warning";
        return <StatusBadge status={row.status} variant={variant} />;
      },
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Marketplace Settlements"
          description="Audit net bank payouts across Amazon, Flipkart, and Meesho. Breakdown marketplace commission fees, shipping deductions, GST TCS, and TDS."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Finance" },
            { label: "Settlements" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/finance/reconciliation">
                  <FileText className="mr-2 h-3.5 w-3.5" />
                  Payment Reconciliation
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                <Download className="mr-2 h-3.5 w-3.5" />
                Export Ledger (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Payout Summary Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Total Disbursed (MTD)"
              value="₹0.00"
              description="Bank verified transfers"
              icon={Landmark}
            />
            <StatCard
              title="Pending Release"
              value="₹0.00"
              description="Scheduled for upcoming cycle"
              icon={Clock}
            />
            <StatCard
              title="Marketplace Fees"
              value="₹0.00"
              description="Commission, closing & shipping"
              icon={DollarSign}
            />
            <StatCard
              title="TCS / TDS Deducted"
              value="₹0.00"
              description="Sec 194-O & GST Section 52"
              icon={Receipt}
            />
          </div>

          {/* Status Navigation Tabs */}
          <div className="flex border-b border-border overflow-x-auto gap-1">
            {SETTLEMENT_TABS.map((tab) => (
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

          {/* Search and Filter Bar */}
          <SearchFilterBar
            searchPlaceholder="Search payouts by Settlement ID, UTR / Bank Reference, or Channel..."
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
            selectedStatus={selectedStatus}
            onStatusChange={setSelectedStatus}
            statusOptions={[
              { value: "COMPLETED", label: "Bank Cleared (UTR Available)" },
              { value: "PROCESSING", label: "In Banking Processing" },
              { value: "PENDING", label: "Scheduled / Pending" },
              { value: "FAILED", label: "Discrepancy / On Hold" },
            ]}
          />

          {/* Operational DataTable */}
          <DataTable<SettlementRecord>
            columns={settlementColumns}
            data={[]}
            emptyMessage="No settlement payouts synced yet"
            emptyDescription="Remittance files and bank settlement reports from connected marketplaces will populate here as payout cycles clear."
          />

          {/* Financial Engine Intelligence Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                    <ShieldCheck className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <CardTitle>Financial Audit & Discrepancy Detection</CardTitle>
                    <CardDescription>
                      Automated UTR bank reconciliation, fee verification, and statutory tax tracking.
                    </CardDescription>
                  </div>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link href="/finance/reconciliation">
                    Inspect Reconciliation
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Bank Statement UTR Match</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Automatically verifies incoming bank credits against unique UTR reference numbers reported by channels.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Fee Itemization</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Line-by-line validation of referral fees, closing fees, pick-and-pack charges, and return processing fees.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Statutory Tax Credits</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Tracks 1% GST TCS (Section 52) and 0.1% Income Tax TDS (Section 194-O) to streamline monthly CA filings.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Overcharge Prevention</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Proactively flags unannounced rate hikes, hidden payment gateway surcharges, and unjustified penalties.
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
