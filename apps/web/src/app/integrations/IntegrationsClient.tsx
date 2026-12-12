"use client";

import Link from "next/link";
import { Link2, ShieldCheck, RefreshCw, CheckCircle2, Clock } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import type { ChannelCapabilityItem, SerializedMarketplaceConnectionAccount } from "./types";
import type { SerializedMeeshoManualProfile } from "@/lib/integrations/meesho-handlers";

interface IntegrationsClientProps {
  accounts: readonly SerializedMarketplaceConnectionAccount[];
  channelCapabilities: readonly ChannelCapabilityItem[];
  meeshoProfile?: SerializedMeeshoManualProfile | null;
}

const CHANNEL_UI_META: Record<
  "AMAZON" | "FLIPKART" | "MEESHO",
  {
    slug: string;
    logoColor: string;
    apiLabel: string;
    description: string;
    features: readonly string[];
  }
> = {
  AMAZON: {
    slug: "amazon",
    logoColor: "bg-amber-500",
    apiLabel: "Official SP-API",
    description:
      "Amazon India Selling Partner API integration. Seller onboarding remains disabled until authentication contracts and credentials are verified.",
    features: ["Order Synchronization", "Inventory Sync", "Settlement Reports", "EasyShip Logistics"],
  },
  FLIPKART: {
    slug: "flipkart",
    logoColor: "bg-blue-600",
    apiLabel: "Official Seller API",
    description:
      "Flipkart Marketplace Seller API integration. Seller onboarding remains disabled until authentication contracts and test credentials are verified.",
    features: ["Order Fetching", "Stock Level Sync", "Flipkart Logistics", "Payment Settlements"],
  },
  MEESHO: {
    slug: "meesho",
    logoColor: "bg-pink-600",
    apiLabel: "Unavailable",
    description:
      "Meesho direct API integration is unavailable. Manual CSV/XLSX import workflows are planned for a future phase.",
    features: [
      "Direct API Unavailable",
      "No Automated Token Sync",
      "Future Phase 3.4 CSV/XLSX Planned",
    ],
  },
};

function resolveChannelCardBadge(
  capability: ChannelCapabilityItem,
  channelAccounts: readonly SerializedMarketplaceConnectionAccount[],
  meeshoProfile?: SerializedMeeshoManualProfile | null
): { status: string; label: string; variant?: "default" | "success" | "warning" | "destructive" | "info" } {
  if (capability.channel === "MEESHO" || capability.availability === "UNAVAILABLE") {
    return meeshoProfile?.isActive
      ? { status: "DISCONNECTED", label: "Manual File Import Ready (API Unavailable)", variant: "info" }
      : { status: "ARCHIVED", label: "Manual Import (API Unavailable)", variant: "default" };
  }

  const primary =
    channelAccounts.find((a) => a.isActive && a.status === "CONNECTED") ??
    channelAccounts.find((a) => a.status === "ERROR") ??
    channelAccounts.find((a) => a.status === "SUSPENDED" || !a.isActive) ??
    channelAccounts[0];

  if (!primary) {
    return capability.connectionEnabled
      ? { status: "DISCONNECTED", label: "Disconnected", variant: "default" }
      : { status: "PENDING", label: "Awaiting API Verification", variant: "warning" };
  }

  if (!primary.isActive || primary.status === "SUSPENDED") {
    return { status: "SUSPENDED", label: "Suspended", variant: "destructive" };
  }
  if (primary.status === "CONNECTED") {
    return { status: "CONNECTED", label: "Connected", variant: "success" };
  }
  if (primary.status === "ERROR") {
    return { status: "ERROR", label: "Error", variant: "destructive" };
  }
  return { status: "DISCONNECTED", label: "Disconnected", variant: "default" };
}

export default function IntegrationsClient({
  accounts,
  channelCapabilities,
  meeshoProfile,
}: IntegrationsClientProps) {
  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Marketplace Connections"
          description="View workspace marketplace connection status, manage sync governance, and inspect synchronization history."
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
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {channelCapabilities.map((capability) => {
              const meta = CHANNEL_UI_META[capability.channel];
              const channelAccounts = accounts.filter((a) => a.channel === capability.channel);
              const badge = resolveChannelCardBadge(capability, channelAccounts, meeshoProfile);
              const primaryAccount =
                capability.channel === "MEESHO" ? null : channelAccounts[0] ?? null;

              return (
                <div
                  key={capability.channel}
                  className="bg-white border border-slate-200/80 rounded-2xl p-6 flex flex-col justify-between hover:border-slate-300 transition-all shadow-xs"
                >
                  <div>
                    <div className="flex items-center justify-between gap-3 mb-4">
                      <div className="flex items-center gap-3">
                        <div
                          className={`h-10 w-10 rounded-xl ${meta.logoColor} flex items-center justify-center text-white font-bold text-base shadow-sm`}
                        >
                          {capability.displayName[0]}
                        </div>
                        <div>
                          <h3 className="font-semibold text-slate-900 text-base">
                            {capability.displayName}
                          </h3>
                          <span className="text-xs text-slate-500">{meta.apiLabel}</span>
                        </div>
                      </div>
                      <StatusBadge
                        status={badge.status}
                        label={badge.label}
                        variant={badge.variant}
                      />
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed mb-4">
                      {meta.description}
                    </p>

                    {primaryAccount ? (
                      <div className="mb-4 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-800 truncate">
                            {primaryAccount.displayName}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {primaryAccount.externalSellerId}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>Sync: {primaryAccount.syncEnabled ? "Enabled" : "Paused"}</span>
                          <span>
                            {primaryAccount.lastSyncedAt
                              ? `Last sync ${new Date(primaryAccount.lastSyncedAt).toLocaleDateString()}`
                              : "Never synced"}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="mb-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-3 text-[11px] text-slate-500 flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span>
                          {capability.channel === "MEESHO"
                            ? meeshoProfile?.isActive
                              ? `Manual File Import Ready (API Unavailable) · Profile v${meeshoProfile.profileVersion}`
                              : "Manual CSV import ready to configure (API unavailable)"
                            : "No workspace account connected · Awaiting API verification"}
                        </span>
                      </div>
                    )}

                    <div className="space-y-2 border-t border-slate-100 pt-4 mb-6">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                        {capability.channel === "MEESHO"
                          ? "Integration Status:"
                          : "Channel Capabilities:"}
                      </span>
                      <div className="grid grid-cols-1 gap-1.5">
                        {meta.features.map((feat) => (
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
                      variant={capability.channel === "MEESHO" ? "outline" : "default"}
                      asChild
                    >
                      <Link href={`/integrations/${meta.slug}`}>
                        <Link2 className="mr-2 h-4 w-4" />
                        {capability.channel === "MEESHO"
                          ? "Open Manual CSV Import"
                          : primaryAccount
                          ? "Manage Account"
                          : "View Connection Status"}
                      </Link>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-slate-900 text-white rounded-2xl p-6">
            <div className="flex items-start gap-4">
              <div className="h-10 w-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shrink-0 mt-0.5">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div>
                <h3 className="font-semibold text-white text-base">
                  Credential Vault &amp; Tenant Isolation
                </h3>
                <p className="text-xs text-slate-300 mt-1.5 leading-relaxed max-w-3xl">
                  Marketplace credentials are encrypted using AES-256-GCM with per-workspace, per-account, and per-version authenticated data (AAD). Secrets are write-only and never returned to the browser.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-slate-400">
                  <span>&bull; AES-256-GCM Credential Vault</span>
                  <span>&bull; Workspace-Scoped Tenant Isolation</span>
                  <span>&bull; Fail-Closed Channel Verification</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
