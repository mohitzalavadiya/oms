"use client";

import { CheckCircle2 } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

const PLANS = [
  {
    name: "Standard Multi-Channel Tier",
    price: "Standard Launch Scope",
    description: "Production SaaS configuration for initial rollout across approved marketplaces.",
    popular: true,
    features: [
      "1 Business Owner per workspace",
      "Approved Marketplaces: Amazon India, Flipkart, Meesho",
      "Unified master product catalog & SKU mapping",
      "Single-warehouse inventory & ATS stock protection",
      "Picklists, dispatch manifests, and shipment tracking",
      "Customer returns, reverse QC, and RTO monitoring",
      "Settlements & statutory GST/TCS reconciliation",
    ],
  },
  {
    name: "Future Tier Expansion",
    price: "Commercialization Phase",
    description: "Multi-tier commercial quotas and volume billing will be configured in post-launch phases.",
    popular: false,
    features: [
      "Configurable monthly order thresholds",
      "Custom marketplace channel limits",
      "Variable rate-limit allocation tiers",
      "Self-serve plan upgrades & invoicing",
    ],
  },
];

export default function AdminPlansClient() {
  return (
    <ContentContainer>
      <PageHeader
        title="SaaS Plans & Feature Entitlements"
        description="Review workspace plan allocations, quota rules, and marketplace channel allowances for the multi-seller platform."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Plans & Features" },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              Plan Management (Post-Launch Scope)
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {PLANS.map((plan) => (
            <Card
              key={plan.name}
              className={`flex flex-col justify-between relative shadow-xs ${
                plan.popular ? "border-primary ring-1 ring-primary/20" : ""
              }`}
            >
              {plan.popular && (
                <div className="absolute -top-2.5 left-4">
                  <Badge variant="primary" className="text-[10px] uppercase font-mono tracking-wider">
                    Default Launch Tier
                  </Badge>
                </div>
              )}
              <CardHeader className="pt-6">
                <CardTitle className="text-base font-bold text-foreground">{plan.name}</CardTitle>
                <p className="text-lg font-bold font-mono text-primary mt-1">{plan.price}</p>
                <CardDescription className="text-xs leading-relaxed mt-1">{plan.description}</CardDescription>
              </CardHeader>

              <CardContent className="space-y-4">
                <div className="space-y-2.5 border-t border-border pt-4">
                  <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider block">
                    Entitlements:
                  </span>
                  {plan.features.map((feat) => (
                    <div key={feat} className="flex items-center text-xs text-foreground">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 mr-2 shrink-0" />
                      <span>{feat}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-4 border-t border-border">
                  <Button size="sm" variant="outline" className="w-full text-xs text-muted-foreground" disabled>
                    Edit Tier Quotas
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Platform Quota Enforcement Policy</CardTitle>
            <CardDescription>
              When a tenant approaches 90% of their monthly order limit, automated warning notifications are dispatched to the Business Owner. Workspaces exceeding 100% of order quotas continue receiving order webhooks without interruption but are queued for automatic upgrade billing.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    </ContentContainer>
  );
}
