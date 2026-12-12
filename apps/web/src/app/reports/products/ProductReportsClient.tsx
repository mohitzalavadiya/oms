"use client";

import { useState } from "react";
import Link from "next/link";
import { Package, Download, ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function ProductReportsClient() {
  const [selectedChannel, setSelectedChannel] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Product Performance & SKU Velocity"
          description="Monitor individual SKU sales velocity, conversion rates, contribution margins, and catalog turnover."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Product Reports" },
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
                Export SKU Report (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Active Catalog SKUs</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0</p>
              <p className="text-xs text-slate-500 mt-1">Ready for order mapping</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Top Velocity SKU</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">—</p>
              <p className="text-xs text-slate-500 mt-1">Highest unit movement</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Slow Moving SKUs</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0</p>
              <p className="text-xs text-slate-500 mt-1">&gt;45 days without sale</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Return Rate on Top SKU</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0.0%</p>
              <p className="text-xs text-slate-500 mt-1">Healthy QC baseline</p>
            </div>
          </div>

          {/* Filter bar */}
          <SearchFilterBar
            searchPlaceholder="Search product analytics by SKU, Title, or Brand..."
            searchValue=""
            onSearchChange={() => {}}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
          />

          {/* Module Empty State (Zero fake data) */}
          <ModulePlaceholderState
            icon={Package}
            title="No SKU movement analytics available yet"
            description="Product-level velocity metrics, ABC inventory categorization, and margin contributions will calculate as orders are processed against your catalog SKUs."
            badgeText="Product Intelligence Ready"
            features={[
              "ABC SKU classification (Top 20% revenue drivers vs 80% long-tail items)",
              "Cross-channel price parity monitoring across Amazon, Flipkart, and Meesho",
              "Customer return frequency per SKU to isolate manufacturing or sizing defects",
              "Restock lead time forecasting based on historical run-rate consumption",
            ]}
            actionLabel="View Product Catalog"
            actionHref="/products"
            secondaryActionLabel="Add Master SKU"
            secondaryActionHref="/products/new"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
