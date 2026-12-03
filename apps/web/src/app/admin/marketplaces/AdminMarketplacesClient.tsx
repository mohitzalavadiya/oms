"use client";

import { RefreshCw, Server } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";

const MARKETPLACE_ADAPTERS = [
  {
    name: "Amazon Selling Partner API (SP-API)",
    channel: "Amazon India",
    endpoint: "https://sellingpartnerapi-eu.amazon.com",
    authMechanism: "LWA (Login with Amazon) OAuth 2.0",
    rateLimitStatus: "Configured (Token Bucket)",
    latency: "—",
    status: "PENDING",
    statusLabel: "Ready for Connector",
    lastHeartbeat: "Awaiting Live Setup (Phase 3)",
  },
  {
    name: "Flipkart Seller API Gateway",
    channel: "Flipkart Marketplace",
    endpoint: "https://api.flipkart.net/sellers",
    authMechanism: "App ID / Secret Bearer Token",
    rateLimitStatus: "Configured (Throttling Window)",
    latency: "—",
    status: "PENDING",
    statusLabel: "Ready for Connector",
    lastHeartbeat: "Awaiting Live Setup (Phase 3)",
  },
  {
    name: "Meesho Supplier Ingestion Adapter",
    channel: "Meesho",
    endpoint: "Pending official integration confirmation",
    authMechanism: "Pending Confirmation",
    rateLimitStatus: "Pending Rate Card",
    latency: "—",
    status: "PENDING",
    statusLabel: "Pending Confirmation",
    lastHeartbeat: "Pending Integration Confirmation",
  },
];

export default function AdminMarketplacesClient() {
  return (
    <ContentContainer>
      <PageHeader
        title="Marketplace API Health & Status"
        description="Monitor upstream API specifications, authentication models, and throttling telemetry across approved channels."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Marketplace Health" },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              <RefreshCw className="mr-2 h-3.5 w-3.5" />
              Gateway Inactive (Phase 3)
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        {/* Marketplace API Status Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {MARKETPLACE_ADAPTERS.map((adapter) => (
            <Card
              key={adapter.channel}
              className="flex flex-col justify-between shadow-xs"
            >
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-3 mb-2">
                  <span className="text-xs font-bold text-foreground">{adapter.channel}</span>
                  <StatusBadge status={adapter.status} label={adapter.statusLabel} />
                </div>
                <CardTitle className="text-sm font-semibold">{adapter.name}</CardTitle>
                <p className="text-[11px] text-muted-foreground font-mono truncate">{adapter.endpoint}</p>
              </CardHeader>

              <CardContent className="space-y-3">
                <div className="space-y-2 border-t border-border pt-3 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Auth Method:</span>
                    <span className="font-medium text-foreground">{adapter.authMechanism}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Gateway Latency:</span>
                    <span className="font-mono text-muted-foreground">{adapter.latency}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Rate Quota:</span>
                    <span className="font-medium text-foreground">{adapter.rateLimitStatus}</span>
                  </div>
                </div>

                <div className="pt-3 border-t border-border flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Heartbeat: {adapter.lastHeartbeat}</span>
                  <span className="font-mono text-primary font-medium">Phase 3 Target</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Throttling Policy Notice */}
        <Card>
          <CardHeader>
            <div className="flex items-start gap-3.5">
              <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
                <Server className="h-5 w-5" />
              </div>
              <div>
                <CardTitle>Channel-Safe Global Concurrency Controls</CardTitle>
                <CardDescription className="mt-1 leading-relaxed">
                  The OMS outbound sync engine uses centralized distributed token buckets to coordinate API calls across all tenant accounts. If Amazon or Flipkart signals HTTP 429 Too Many Requests, outbound calls automatically backoff without dropping tenant synchronization jobs.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
        </Card>
      </div>
    </ContentContainer>
  );
}
