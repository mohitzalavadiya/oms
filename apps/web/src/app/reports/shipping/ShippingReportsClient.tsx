"use client";

import { useState } from "react";
import Link from "next/link";
import { Truck, Download, ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function ShippingReportsClient() {
  const [selectedChannel, setSelectedChannel] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Shipping & Logistics Carrier SLA Report"
          description="Audit carrier delivery SLA compliance, average transit time by postal zone, Non-Delivery Report (NDR) rates, and freight expense efficiency."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Shipping Reports" },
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
                Export Logistics CSV (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Average Delivery Transit</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0.0 Days</p>
              <p className="text-xs text-slate-500 mt-1">From warehouse dispatch scan</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Carrier SLA Adherence</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">100.0%</p>
              <p className="text-xs text-slate-500 mt-1">Delivered within promised window</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">First Attempt Delivery Rate</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">0.0%</p>
              <p className="text-xs text-slate-500 mt-1">Successful initial delivery</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Average Shipping Cost / Unit</span>
              <p className="text-2xl font-bold text-slate-900 mt-1">₹0.00</p>
              <p className="text-xs text-slate-500 mt-1">Net freight expenditure</p>
            </div>
          </div>

          {/* Filter bar */}
          <SearchFilterBar
            searchPlaceholder="Filter logistics reports by Courier, Zone (A/B/C/D/E), or City..."
            searchValue=""
            onSearchChange={() => {}}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
          />

          {/* Module Empty State (Zero fake shipping data) */}
          <ModulePlaceholderState
            icon={Truck}
            title="No logistics telemetry recorded yet"
            description="Logistics performance data, carrier comparison charts, and delivery zone SLA compliance will populate as package manifests are scanned by shipping carriers."
            badgeText="Logistics Analytics Ready"
            features={[
              "Marketplace carrier benchmark scorecards and delivery SLA compliance",
              "Postal zone speed breakdown (Intra-city Zone A, Regional Zone B, Metro-to-Metro Zone C, Rest of India Zone D)",
              "NDR resolution effectiveness tracking (Conversion of delivery exceptions to successful deliveries)",
              "Volumetric weight discrepancy detection to prevent courier freight billing leaks",
            ]}
            actionLabel="View Shipments"
            actionHref="/fulfilment/shipments"
            secondaryActionLabel="Check Picklists"
            secondaryActionHref="/fulfilment/picklists"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
