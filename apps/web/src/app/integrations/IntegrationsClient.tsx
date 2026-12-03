"use client";

import Link from "next/link";
import { Link2, ShieldCheck, RefreshCw, CheckCircle2 } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";

const APPROVED_CHANNELS = [
  {
    id: "amazon",
    name: "Amazon India",
    slug: "amazon",
    logoColor: "bg-amber-500",
    description: "Official Selling Partner API (SP-API). Ingest FBA & EasyShip orders, sync available-to-sell inventory, and download settlement reports.",
    features: ["Order Synchronization", "Inventory Sync", "Settlement Reports", "EasyShip Logistics"],
    status: "DISCONNECTED",
    statusLabel: "Ready to Connect",
    apiLabel: "Official Partner API",
  },
  {
    id: "flipkart",
    name: "Flipkart",
    slug: "flipkart",
    logoColor: "bg-blue-600",
    description: "Flipkart Marketplace Seller API. Direct connection for marketplace orders, listing stock updates, and dispatch manifest coordination.",
    features: ["Order Fetching", "Stock Level Sync", "Flipkart Logistics", "Payment Settlements"],
    status: "DISCONNECTED",
    statusLabel: "Ready to Connect",
    apiLabel: "Official Partner API",
  },
  {
    id: "meesho",
    name: "Meesho",
    slug: "meesho",
    logoColor: "bg-pink-600",
    description: "Meesho integration is planned for a future phase. Official technical integration availability is pending confirmation.",
    features: [
      "Planned Initial Marketplace Scope",
      "Technical Architecture Under Review",
      "Official Developer API Pending",
    ],
    status: "PENDING",
    statusLabel: "Planned",
    apiLabel: "Phase 3 Scope",
  },
];

export default function IntegrationsClient() {
  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Marketplace Connections"
          description="Connect your official marketplace seller accounts. Multichannel orders, catalog inventory, and settlement remittances synchronize securely."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Integrations" },
            { label: "Marketplace Connections" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/integrations/sync-history">
                  <RefreshCw className="mr-2 h-4 w-4" />
                  View Sync History
                </Link>
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Marketplace cards (Strictly Amazon, Flipkart, Meesho only) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {APPROVED_CHANNELS.map((channel) => (
              <div
                key={channel.id}
                className="bg-white border border-slate-200/80 rounded-2xl p-6 flex flex-col justify-between hover:border-slate-300 transition-all shadow-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <div className="flex items-center gap-3">
                      <div className={`h-10 w-10 rounded-xl ${channel.logoColor} flex items-center justify-center text-white font-bold text-base shadow-sm`}>
                        {channel.name[0]}
                      </div>
                      <div>
                        <h3 className="font-semibold text-slate-900 text-base">{channel.name}</h3>
                        <span className="text-xs text-slate-500">{channel.apiLabel}</span>
                      </div>
                    </div>
                    <StatusBadge status="PENDING" label={channel.statusLabel} />
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed mb-5">
                    {channel.description}
                  </p>

                  <div className="space-y-2 border-t border-slate-100 pt-4 mb-6">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                      {channel.id === "meesho" ? "Integration Status:" : "Supported Integrations:"}
                    </span>
                    <div className="grid grid-cols-1 gap-1.5">
                      {channel.features.map((feat) => (
                        <div key={feat} className="flex items-center text-xs text-slate-600">
                          <CheckCircle2 className="h-3.5 w-3.5 text-indigo-600 mr-2 shrink-0" />
                          <span>{feat}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-2">
                  <Button
                    size="sm"
                    className="w-full"
                    variant={channel.id === "meesho" ? "outline" : "default"}
                    asChild
                  >
                    <Link href={`/integrations/${channel.slug}`}>
                      <Link2 className="mr-2 h-4 w-4" />
                      {channel.id === "meesho" ? "View Details" : "Configure Account"}
                    </Link>
                  </Button>
                </div>
              </div>
            ))}
          </div>

          {/* Security & Token Vault Guarantee Banner */}
          <div className="bg-slate-900 text-white rounded-2xl p-6">
            <div className="flex items-start gap-4">
              <div className="h-10 w-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shrink-0 mt-0.5">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div>
                <h3 className="font-semibold text-white text-base">Enterprise Token Security &amp; Tenant Isolation</h3>
                <p className="text-xs text-slate-300 mt-1.5 leading-relaxed max-w-3xl">
                  All marketplace OAuth tokens, client credentials, and access keys are encrypted using AES-256-GCM before storage in our credential vault. Your marketplace tokens are strictly isolated to your workspace and never shared across tenants.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-slate-400">
                  <span>&bull; OAuth 2.0 PKCE Handshake</span>
                  <span>&bull; Automated Refresh Token Rotation</span>
                  <span>&bull; Read/Write Rate Limit Backoff Engine</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
