"use client";

import Link from "next/link";
import { BarChart3, TrendingUp, Package, Truck, RotateCcw, DollarSign, ArrowRight, Download, Calendar } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

const REPORT_CATEGORIES = [
  {
    title: "Sales Performance",
    href: "/reports/sales",
    icon: TrendingUp,
    description: "Gross revenue, unit velocity, average order value (AOV), and regional geographic sales distribution.",
    color: "text-indigo-600 bg-indigo-50 border-indigo-200",
  },
  {
    title: "Product Analytics",
    href: "/reports/products",
    icon: Package,
    description: "Top-selling SKUs, inventory turnover rates, conversion performance, and dead-stock identification.",
    color: "text-indigo-600 bg-indigo-50 border-indigo-200",
  },
  {
    title: "Inventory & Valuation",
    href: "/reports/inventory",
    icon: BarChart3,
    description: "Available-to-sell inventory valuation, stockout warnings, aging analysis, and reorder point forecasts.",
    color: "text-emerald-600 bg-emerald-50 border-emerald-200",
  },
  {
    title: "Shipping & Logistics",
    href: "/reports/shipping",
    icon: Truck,
    description: "Carrier SLA compliance, average delivery transit times, zone performance, and NDR breakdown.",
    color: "text-sky-600 bg-sky-50 border-sky-200",
  },
  {
    title: "Returns & RTO Analysis",
    href: "/reports/returns",
    icon: RotateCcw,
    description: "Customer return rates by category, return reasons breakdown, and high-risk pincode RTO frequency.",
    color: "text-amber-600 bg-amber-50 border-amber-200",
  },
  {
    title: "Net Profitability",
    href: "/reports/profitability",
    icon: DollarSign,
    description: "SKU-level gross margin after COGS, channel commissions, reverse logistics, and marketing deductions.",
    color: "text-purple-600 bg-purple-50 border-purple-200",
  },
  {
    title: "Amazon Operations",
    href: "/reports/amazon",
    icon: BarChart3,
    description: "Amazon India orders, COD/prepaid mix, cancellations, returns, and settlement reconciliation.",
    color: "text-amber-700 bg-amber-50 border-amber-200",
  },
];

export default function ReportsHubClient() {
  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Reports & Analytics Intelligence"
          description="Consolidated multichannel business intelligence. Real-time metrics across sales velocity, operational fulfilment, reverse logistics, and unit economics."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Insights" },
            { label: "Reports & Analytics" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled>
                <Calendar className="mr-2 h-4 w-4" />
                Last 30 Days
              </Button>
              <Button size="sm" variant="outline" disabled className="text-slate-400">
                <Download className="mr-2 h-4 w-4" />
                Export Report (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-8">
          {/* Report Modules Directory */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {REPORT_CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              return (
                <Link
                  key={cat.href}
                  href={cat.href}
                  className="group bg-white border border-slate-200/80 hover:border-indigo-400 hover:shadow-xs rounded-2xl p-5 transition-all flex flex-col justify-between"
                >
                  <div>
                    <div className={`h-11 w-11 rounded-lg border flex items-center justify-center mb-4 ${cat.color}`}>
                      <Icon className="h-5 w-5" />
                    </div>
                    <h3 className="font-semibold text-slate-900 group-hover:text-indigo-600 transition-colors">
                      {cat.title}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                      {cat.description}
                    </p>
                  </div>
                  <div className="mt-4 pt-4 border-t border-slate-100 flex items-center text-xs font-medium text-indigo-600 group-hover:translate-x-0.5 transition-transform">
                    <span>Open report</span>
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </div>
                </Link>
              );
            })}
          </div>

          {/* Analytics Engine Readiness Notice (Zero fabricated data) */}
          <ModulePlaceholderState
            icon={BarChart3}
            title="Multichannel analytics engine is ready"
            description="Analytics and trend lines aggregate in real time as orders, inventory transactions, shipments, and settlement records process through your OMS."
            badgeText="BI Pipeline Active"
            features={[
              "Real-time data aggregation across Amazon, Flipkart, and Meesho channels",
              "Automatic GST TCS, TDS, and marketplace commission deduction accounting",
              "SKU-level profitability calculation considering landing cost and reverse transit loss",
              "Exportable CSV, Excel, and PDF reports formatted for direct accounting ingestion",
            ]}
            actionLabel="Check Orders Stream"
            actionHref="/orders"
            secondaryActionLabel="View Marketplace Connections"
            secondaryActionHref="/integrations"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
