"use client";

import Link from "next/link";
import { CheckCircle2, ShieldCheck, History } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";

export default function SubscriptionBillingClient() {
  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Subscription & Billing"
          description="Manage your OMS SaaS subscription, channel capacity limits, and billing details."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Settings", href: "/settings/business" },
            { label: "Subscription & Billing" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/settings/billing/history">
                  <History className="mr-2 h-3.5 w-3.5" />
                  Billing History
                </Link>
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Current Plan Overview Card */}
          <Card>
            <CardHeader className="pb-4 border-b border-border">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-sm bg-primary/10 text-primary border border-primary/20">
                      DEFAULT WORKSPACE PLAN
                    </span>
                    <StatusBadge status="ACTIVE" label="Active Workspace" />
                  </div>
                  <CardTitle className="text-xl font-bold mt-2">Multi-Channel OMS Access</CardTitle>
                  <CardDescription className="text-xs">
                    Single Business Owner workspace with access to approved marketplaces: Amazon India, Flipkart, and Meesho.
                  </CardDescription>
                </div>
                <div className="text-left md:text-right">
                  <span className="text-[11px] text-muted-foreground block uppercase tracking-wider">Workspace Billing Status</span>
                  <span className="text-lg font-bold font-mono text-foreground">Active</span>
                  <span className="text-xs text-muted-foreground"> (Launch Scope)</span>
                </div>
              </div>
            </CardHeader>

            {/* Tier Quotas */}
            <CardContent className="pt-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="space-y-2">
                  <div className="flex justify-between text-xs font-medium text-foreground">
                    <span>Monthly Orders Handled</span>
                    <span className="font-mono text-muted-foreground">0 Processed</span>
                  </div>
                  <div className="w-full bg-muted h-1.5 rounded-full overflow-hidden">
                    <div className="bg-primary h-full rounded-full" style={{ width: "0%" }}></div>
                  </div>
                  <span className="text-[11px] text-muted-foreground">Standard launch capacity</span>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between text-xs font-medium text-foreground">
                    <span>Integrated Marketplaces</span>
                    <span className="font-mono text-muted-foreground">0 / 3 active</span>
                  </div>
                  <div className="w-full bg-muted h-1.5 rounded-full overflow-hidden">
                    <div className="bg-primary h-full rounded-full" style={{ width: "0%" }}></div>
                  </div>
                  <span className="text-[11px] text-muted-foreground">Amazon, Flipkart, Meesho</span>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between text-xs font-medium text-foreground">
                    <span>Master SKU Capacity</span>
                    <span className="font-mono text-muted-foreground">0 Products</span>
                  </div>
                  <div className="w-full bg-muted h-1.5 rounded-full overflow-hidden">
                    <div className="bg-primary h-full rounded-full" style={{ width: "0%" }}></div>
                  </div>
                  <span className="text-[11px] text-muted-foreground">Unified master catalog</span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Plan Details & Features Included */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <DetailSection
                title="Included Platform Capabilities"
                subtitle="Approved modules available to your workspace"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  {[
                    "Multi-marketplace Order Management",
                    "Master Catalog & SKU Mapping",
                    "Single-Warehouse Inventory & ATS",
                    "Picklists & Fulfilment Workflows",
                    "Customer Returns & RTO Intelligence",
                    "Settlements & Reconciliation Hub",
                    "Standard Business Intelligence Reports",
                    "Workspace Security & Audit Logging",
                  ].map((feat) => (
                    <div key={feat} className="flex items-center text-xs text-foreground">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 mr-2 shrink-0" />
                      <span>{feat}</span>
                    </div>
                  ))}
                </div>
              </DetailSection>

              <DetailSection
                title="Payment & Invoicing Information"
                subtitle="Billing account configuration"
                items={[
                  { label: "Payment Method", value: "No payment method required during initial phase" },
                  { label: "Billing Cycle", value: "Standard Workspace Access" },
                  { label: "Billing Contact", value: "Business Owner Account" },
                  { label: "Tax Invoice GSTIN", value: "Configured in Business Profile" },
                ]}
              />
            </div>

            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle>Need Custom Enterprise Quotas?</CardTitle>
                  <CardDescription>
                    High-volume sellers requiring custom API rate limits, private warehouse integrations, or custom ERP webhooks can contact our enterprise team.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Button size="sm" variant="outline" className="w-full text-muted-foreground" disabled>
                    Contact Enterprise Support
                  </Button>
                </CardContent>
              </Card>

              <div className="bg-card border border-border rounded-lg p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">GST-Compliant Invoicing</h4>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                      All subscription billing invoices include B2B GST tax invoices with your company GSTIN for 100% Input Tax Credit (ITC) eligibility.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
