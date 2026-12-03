"use client";

import { useState } from "react";
import Link from "next/link";
import { BarChart3, Download, ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function InventoryReportsClient() {
  const [selectedChannel, setSelectedChannel] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Inventory Valuation & Stock Health Report"
          description="Audit total warehouse asset valuation, stock turnover ratio, days of inventory remaining (DOI), and aging stock."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Inventory Reports" },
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
                Export Valuation (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Total Stock Valuation</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">At landed purchase cost</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Days of Inventory (DOI)</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0 Days</p>
              <p className="text-xs text-slate-500 mt-1">Average warehouse buffer</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Stockout Risk SKUs</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0</p>
              <p className="text-xs text-slate-500 mt-1">Below minimum threshold</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Dead Stock Exposure</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">&gt;90 days holding capital</p>
            </div>
          </div>

          {/* Filter bar */}
          <SearchFilterBar
            searchPlaceholder="Search inventory valuation by SKU or Category..."
            searchValue=""
            onSearchChange={() => {}}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
          />

          {/* Module Empty State (Zero fake inventory data) */}
          <ModulePlaceholderState
            icon={BarChart3}
            title="No inventory valuation ledger generated"
            description="Inventory asset valuations, stock turnover ratios, and automated reorder alerts will calculate once inventory batches are stocked in your warehouse."
            badgeText="Inventory Valuation Engine Ready"
            features={[
              "FIFO (First-In, First-Out) inventory valuation accounting compliant with Indian AS-2",
              "Aging stock analysis (0-30, 31-60, 61-90, 90+ days) to avoid holding capital stagnation",
              "Automated reorder point calculation with safety stock buffers based on supplier lead times",
              "Real-time available-to-sell (ATS) vs reserved stock health audit across all channels",
            ]}
            actionLabel="View Current Inventory"
            actionHref="/inventory"
            secondaryActionLabel="Check Stock Movements"
            secondaryActionHref="/inventory/movements"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
