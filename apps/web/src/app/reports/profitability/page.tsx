"use client";

import { useState } from "react";
import Link from "next/link";
import { DollarSign, Download, ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function ProfitabilityReportsPage() {
  const [selectedChannel, setSelectedChannel] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Net Unit Economics & Profitability Report"
          description="SKU-level and order-level net profitability after Cost of Goods Sold (COGS), marketplace commission fees, shipping freight, and reverse return costs."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Profitability Reports" },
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
                Export P&amp;L (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Gross Sales GMV</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Gross merchandise value</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Cost of Goods Sold (COGS)</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Inventory purchase valuation</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Channel &amp; Freight Fees</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Commissions, shipping &amp; reverse fees</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Estimated Net Profit</span>
              <p className="text-2xl font-bold text-emerald-600 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">0.0% net margin</p>
            </div>
          </div>

          {/* Filter bar */}
          <SearchFilterBar
            searchPlaceholder="Search unit economics by SKU, Brand, or Category..."
            searchValue=""
            onSearchChange={() => {}}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
          />

          {/* Module Empty State (Zero fake financial data) */}
          <ModulePlaceholderState
            icon={DollarSign}
            title="No profit and loss calculations available yet"
            description="True SKU-level contribution margins and net bottom-line figures will calculate automatically once orders and inventory purchase costs are linked."
            badgeText="P&amp;L Engine Active"
            features={[
              "True SKU-level contribution margin calculations factoring in purchase cost + taxes",
              "Real-time deduction of marketplace commission, fixed closing fee, and shipping charges",
              "Reverse transit and unbox inspection loss factored into true product margins",
              "Comparative channel profitability to show where each SKU yields the highest net return",
            ]}
            actionLabel="View Products"
            actionHref="/products"
            secondaryActionLabel="Check Settlements"
            secondaryActionHref="/finance/settlements"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
