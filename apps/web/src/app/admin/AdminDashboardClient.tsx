"use client";

import Link from "next/link";
import {
  Building2,
  Sliders,
  Activity,
  Cpu,
  FileText,
  Settings,
  ArrowRight,
  Radio,
  Clock,
  Webhook,
} from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatCard } from "@/components/shared/StatCard";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import type {
  SerializedAdminBusinessSummary,
  SerializedAdminRedactedAuditLogSummary,
  SerializedAdminRedactedMarketplaceAccountSummary,
  SerializedAdminRedactedSyncJobSummary,
  SerializedAdminRedactedWebhookEventSummary,
} from "@/lib/admin/serializers";

interface AdminDashboardClientProps {
  businesses: SerializedAdminBusinessSummary[];
  marketplaceAccounts: SerializedAdminRedactedMarketplaceAccountSummary[];
  syncJobs: SerializedAdminRedactedSyncJobSummary[];
  webhookEvents: SerializedAdminRedactedWebhookEventSummary[];
  recentAuditLogs: SerializedAdminRedactedAuditLogSummary[];
}

export default function AdminDashboardClient({
  businesses,
  marketplaceAccounts,
  syncJobs,
  webhookEvents,
  recentAuditLogs,
}: AdminDashboardClientProps) {
  const activeBusinesses = businesses.filter((b) => b.owner.status === "ACTIVE").length;
  const suspendedBusinesses = businesses.filter((b) => b.owner.status === "SUSPENDED").length;
  const activeAccounts = marketplaceAccounts.filter((a) => a.isActive).length;
  const failedJobs = syncJobs.filter((j) => j.status === "FAILED").length;
  const pendingOrRunningJobs = syncJobs.filter(
    (j) => j.status === "QUEUED" || j.status === "RUNNING"
  ).length;
  const failedWebhooks = webhookEvents.filter(
    (w) => w.resolutionStatus === "FAILED"
  ).length;

  const moduleCards = [
    {
      title: "Registered Businesses",
      href: "/admin/businesses",
      icon: Building2,
      count: `${businesses.length} Tenant${businesses.length === 1 ? "" : "s"}`,
      description:
        "Inspect tenant workspaces, verify GSTIN details, and govern business owner account status.",
    },
    {
      title: "Marketplace Accounts",
      href: "/admin/marketplaces",
      icon: Activity,
      count: `${marketplaceAccounts.length} Account${marketplaceAccounts.length === 1 ? "" : "s"}`,
      description:
        "Inspect redacted marketplace connections across tenants and toggle account status or sync flags.",
    },
    {
      title: "Sync Jobs & Webhooks",
      href: "/admin/jobs",
      icon: Cpu,
      count: `${syncJobs.length} Job${syncJobs.length === 1 ? "" : "s"}`,
      description:
        "Monitor queued, failed, or cancelled sync jobs, cancel pending runs, or requeue failed jobs.",
    },
    {
      title: "Platform-Wide Audit Trail",
      href: "/admin/audit-logs",
      icon: FileText,
      count: `${recentAuditLogs.length} Recent`,
      description:
        "Review immutable administrative operations, tenant lifecycle changes, and redacted security events.",
    },
    {
      title: "SaaS Plans & Entitlements",
      href: "/admin/plans",
      icon: Sliders,
      count: "Read-Only",
      description:
        "Informational tier catalog overview. Plan billing and quota mutations are post-launch scope.",
    },
    {
      title: "Platform Infrastructure Settings",
      href: "/admin/settings",
      icon: Settings,
      count: "Read-Only",
      description:
        "Informational platform policy overview. Global configuration editing is not enabled in this release.",
    },
  ];

  return (
    <ContentContainer>
      <PageHeader
        title="Platform Administration Dashboard"
        description="Unified multi-tenant workspace governance, marketplace account oversight, and sync/audit telemetry."
        breadcrumbs={[{ label: "Platform Admin", href: "/admin" }, { label: "Overview" }]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href="/admin/jobs">
                <Activity className="mr-2 h-3.5 w-3.5 text-emerald-600" />
                Jobs &amp; Webhooks
              </Link>
            </Button>
            <Button size="sm" asChild>
              <Link href="/admin/businesses">
                <Building2 className="mr-2 h-3.5 w-3.5" />
                View Businesses
              </Link>
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            title="Registered Businesses"
            value={String(businesses.length)}
            description={`${activeBusinesses} active, ${suspendedBusinesses} suspended`}
            icon={Building2}
          />
          <StatCard
            title="Marketplace Accounts"
            value={String(marketplaceAccounts.length)}
            description={`${activeAccounts} active across tenants`}
            icon={Radio}
          />
          <StatCard
            title="Sync Jobs"
            value={String(syncJobs.length)}
            description={`${pendingOrRunningJobs} queued/running, ${failedJobs} failed`}
            icon={Clock}
          />
          <StatCard
            title="Webhook Events"
            value={String(webhookEvents.length)}
            description={`${failedWebhooks} failed in recent 50`}
            icon={Webhook}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {moduleCards.map((card) => {
            const Icon = card.icon;
            return (
              <Link key={card.href} href={card.href} className="group block">
                <Card className="h-full p-5 hover:border-primary/50 transition-all flex flex-col justify-between group-hover:shadow-xs">
                  <div>
                    <div className="flex items-center justify-between mb-3.5">
                      <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary group-hover:scale-105 transition-transform">
                        <Icon className="h-4.5 w-4.5" />
                      </div>
                      <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-sm bg-muted text-muted-foreground border border-border">
                        {card.count}
                      </span>
                    </div>
                    <h3 className="font-semibold text-foreground group-hover:text-primary transition-colors text-sm">
                      {card.title}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                      {card.description}
                    </p>
                  </div>
                  <div className="mt-4 pt-3.5 border-t border-border flex items-center text-xs font-medium text-primary group-hover:translate-x-0.5 transition-transform">
                    <span>Open module</span>
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </div>
                </Card>
              </Link>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader className="pb-3 border-b border-border">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-sm">Recent Tenant Workspaces</CardTitle>
                  <CardDescription className="text-xs">
                    Latest registered businesses from PostgreSQL
                  </CardDescription>
                </div>
                <Button variant="ghost" size="sm" asChild className="text-xs h-7">
                  <Link href="/admin/businesses">View all</Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {businesses.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  No registered businesses found.
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {businesses.slice(0, 5).map((biz) => (
                    <Link
                      key={biz.workspaceId}
                      href={`/admin/businesses/${biz.workspaceId}`}
                      className="flex items-center justify-between p-3.5 hover:bg-muted/30 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground truncate">
                          {biz.legalName ?? biz.name}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {biz.owner.email} · {biz.counts.orders} orders
                        </div>
                      </div>
                      <StatusBadge
                        status={biz.owner.status}
                        variant={biz.owner.status === "ACTIVE" ? "success" : "destructive"}
                      />
                    </Link>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3 border-b border-border">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-sm">Recent Audit Trail</CardTitle>
                  <CardDescription className="text-xs">
                    Latest platform-wide administrative and operational events
                  </CardDescription>
                </div>
                <Button variant="ghost" size="sm" asChild className="text-xs h-7">
                  <Link href="/admin/audit-logs">View all</Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {recentAuditLogs.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  No audit log entries recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {recentAuditLogs.slice(0, 5).map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between p-3.5 gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-medium text-foreground truncate">
                          {log.action}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {log.resource}
                          {log.resourceId ? ` · ${log.resourceId}` : ""}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                        {new Date(log.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </ContentContainer>
  );
}
