"use client";

import { useState } from "react";
import Link from "next/link";
import { RotateCcw, Download, ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function ReturnsReportsClient() {
  const [selectedChannel, setSelectedChannel] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Returns & RTO Analysis Report"
          description="Analyze customer return root causes, RTO undelivered trends, reverse logistics freight expenses, and claim recovery yields."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Returns Reports" },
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
                Export Returns CSV (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Overall Return Rate</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0.0%</p>
              <p className="text-xs text-slate-500 mt-1">Returns / Total fulfilled orders</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">RTO Percentage</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0.0%</p>
              <p className="text-xs text-slate-500 mt-1">Undelivered COD & prepaid</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Restockable QC Yield</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">100.0%</p>
              <p className="text-xs text-slate-500 mt-1">Restocked without loss</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">SPF Claims Approved</span>
              <p className="text-2xl font-bold text-emerald-600 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Marketplace fraud reimbursement</p>
            </div>
          </div>

          {/* Filter bar */}
          <SearchFilterBar
            searchPlaceholder="Filter return analysis by Reason, SKU, or Pincode..."
            searchValue=""
            onSearchChange={() => {}}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
          />

          {/* Module Empty State (Zero fake returns data) */}
          <ModulePlaceholderState
            icon={RotateCcw}
            title="No return analysis data generated"
            description="Customer return root-cause trends, courier NDR performance, and high-risk delivery clusters will populate as reverse logistics events process."
            badgeText="Reverse Analytics Ready"
            features={[
              "Category-wise return reason breakdown (Defective, Size mismatch, Changed mind, Not as pictured)",
              "Pincode risk profiling to proactively restrict COD for areas with >30% historical RTO rates",
              "Reverse freight cost impact analysis per unit returned",
              "Seller Protection Fund (SPF) recovery rate tracking across Amazon and Flipkart",
            ]}
            actionLabel="View Customer Returns"
            actionHref="/returns"
            secondaryActionLabel="Check RTO Overview"
            secondaryActionHref="/returns/rto"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
