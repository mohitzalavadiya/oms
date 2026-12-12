"use client";

import { useState } from "react";
import Link from "next/link";
import { TrendingUp, Download, ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function SalesReportClient() {
  const [selectedChannel, setSelectedChannel] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Sales Velocity & Revenue Report"
          description="Analyze gross sales, net revenue, average order value (AOV), and unit volume trends across Amazon, Flipkart, and Meesho."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Sales Reports" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/reports">
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  All Reports
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-slate-400">
                <Download className="mr-2 h-4 w-4" />
                Export Sales CSV (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Gross Merchandise Value (GMV)</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Total customer invoices</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Total Units Shipped</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0</p>
              <p className="text-xs text-slate-500 mt-1">Net of cancellations</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Average Order Value (AOV)</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Per transaction basket</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Tax Billed (GST)</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">IGST / CGST / SGST output liability</p>
            </div>
          </div>

          {/* Filter bar */}
          <SearchFilterBar
            searchPlaceholder="Filter sales by SKU, Category, or State..."
            searchValue=""
            onSearchChange={() => {}}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
          />

          {/* Module Empty State (Zero fake sales data) */}
          <ModulePlaceholderState
            icon={TrendingUp}
            title="No sales transactions recorded in selected period"
            description="Sales analytics curves and regional breakdown will populate automatically as connected channels sync incoming fulfilled orders."
            badgeText="Sales Analytics Pipeline Ready"
            features={[
              "Channel-by-channel revenue attribution (Amazon vs Flipkart vs Meesho)",
              "Day-over-day and month-over-month growth velocity comparative analysis",
              "State-wise and tier-1/tier-2 city demand heatmapping for warehouse staging",
              "Automated GSTR-1 matching exports with item-wise GST rate categorization",
            ]}
            actionLabel="View Orders"
            actionHref="/orders"
            secondaryActionLabel="Check Marketplace Connections"
            secondaryActionHref="/integrations"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
