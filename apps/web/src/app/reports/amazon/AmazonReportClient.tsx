"use client";

import Link from "next/link";
import { ArrowLeft, BarChart3, CheckCircle2, RotateCcw, ShoppingBag, Wallet } from "lucide-react";
import type { AmazonOperationalReport } from "@oms/database";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { StatCard } from "@/components/shared/StatCard";
import { Button } from "@/components/ui/button";

interface AmazonReportClientProps {
  report: AmazonOperationalReport;
}

export default function AmazonReportClient({ report }: AmazonReportClientProps) {
  return (
    <AppShell>
      <ContentContainer className="space-y-6">
        <PageHeader
          title="Amazon India Operational Report"
          description="Workspace-scoped Amazon order, cancellation, COD/prepaid mix, return, and settlement reconciliation summary."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Reports", href: "/reports" },
            { label: "Amazon Operations" },
          ]}
          actions={
            <Button variant="outline" asChild>
              <Link href="/reports">
                <ArrowLeft className="mr-2 h-4 w-4" />
                Back to Reports
              </Link>
            </Button>
          }
        />

        {!report.hasData ? (
          <ModulePlaceholderState
            title="No Amazon Operational Data Yet"
            description="No persisted Amazon orders, returns, or settlement records exist in this workspace yet. Connect your Amazon India account and run synchronization to populate this report."
            icon={BarChart3}
            actionLabel="Go to Amazon Integration"
            actionHref="/integrations/amazon"
          />
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                title="Amazon Orders"
                value={String(report.orders.totalOrders)}
                description={`${report.orders.totalUnitsOrdered} units · ₹${report.orders.totalOrderValueInr}`}
                icon={ShoppingBag}
              />
              <StatCard
                title="Cancelled Orders"
                value={String(report.orders.cancelledOrders)}
                description="Orders in CANCELLED status"
                icon={RotateCcw}
              />
              <StatCard
                title="Amazon Returns"
                value={String(report.returns.totalReturns)}
                description="Return requests linked to Amazon orders"
                icon={RotateCcw}
              />
              <StatCard
                title="Settlement Batches"
                value={String(report.settlements.totalBatches)}
                description={`${report.settlements.reconciledBatches} reconciled · ₹${report.settlements.expectedPayableInr}`}
                icon={Wallet}
              />
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="text-sm font-semibold text-slate-900">
                  Order Status Breakdown
                </h2>
                <div className="mt-3 space-y-2 text-xs">
                  {Object.entries(report.orders.statusBreakdown).length === 0 ? (
                    <p className="text-slate-500">No Amazon orders in selected range.</p>
                  ) : (
                    Object.entries(report.orders.statusBreakdown).map(([status, count]) => (
                      <div
                        key={status}
                        className="flex items-center justify-between border-b border-slate-100 pb-1.5"
                      >
                        <span className="font-mono text-slate-700">{status}</span>
                        <span className="font-semibold text-slate-900">{count}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="text-sm font-semibold text-slate-900">
                  Verified Payment Mix (INR)
                </h2>
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                    <span className="font-medium text-slate-700">PREPAID</span>
                    <span className="font-mono text-slate-900">
                      {report.orders.paymentMix.PREPAID.count} orders (₹
                      {report.orders.paymentMix.PREPAID.totalInr})
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                    <span className="font-medium text-slate-700">COD</span>
                    <span className="font-mono text-slate-900">
                      {report.orders.paymentMix.COD.count} orders (₹
                      {report.orders.paymentMix.COD.totalInr})
                    </span>
                  </div>
                  {report.orders.paymentMix.OTHER.count > 0 && (
                    <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                      <span className="font-medium text-slate-700">OTHER</span>
                      <span className="font-mono text-slate-900">
                        {report.orders.paymentMix.OTHER.count} orders (₹
                        {report.orders.paymentMix.OTHER.totalInr})
                      </span>
                    </div>
                  )}
                </div>

                <div className="mt-5 flex items-center justify-between rounded-md bg-slate-50 p-3 text-xs text-slate-700">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    Financial Ledger Entries
                  </span>
                  <span className="font-semibold">
                    {report.settlements.totalFinancialTransactions} transactions ·{" "}
                    {report.settlements.pendingOrDisputedBatches} pending/disputed batches
                  </span>
                </div>
              </div>
            </div>
          </>
        )}
      </ContentContainer>
    </AppShell>
  );
}
