"use client";

import Link from "next/link";
import { ArrowLeft, FileText } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { ModulePlaceholderState } from "@/components/shared/ModulePlaceholderState";
import { Button } from "@/components/ui/button";

export default function BillingHistoryClient() {
  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Subscription Billing History"
          description="View past subscription invoices, payment receipts, and download GST tax invoices for accounting records."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Settings", href: "/settings/business" },
            { label: "Billing", href: "/settings/billing" },
            { label: "History" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/settings/billing">
                  <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                  Back to Subscription
                </Link>
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Module Empty State (Zero fake invoices) */}
          <ModulePlaceholderState
            icon={FileText}
            title="No billing invoices generated yet"
            description="Your monthly subscription tax invoices and GST receipts will be listed here after your initial subscription billing cycle."
            badgeText="Billing Engine Ready"
            features={[
              "B2B GST Tax Invoices formatted with your company GSTIN and legal name",
              "Instant PDF download for corporate tax filing and accounts department",
              "Itemized breakdown of base plan and any additional volume add-ons",
              "Direct payment transaction references and automated renewal receipts",
            ]}
            actionLabel="View Current Subscription"
            actionHref="/settings/billing"
            secondaryActionLabel="Check Business Profile"
            secondaryActionHref="/settings/business"
          />
        </div>
      </ContentContainer>
    </AppShell>
  );
}
