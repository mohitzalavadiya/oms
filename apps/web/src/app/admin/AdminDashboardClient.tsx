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
  ShieldCheck,
  Radio,
  Clock,
  Lock,
} from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatCard } from "@/components/shared/StatCard";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const ADMIN_MODULE_CARDS = [
  {
    title: "Registered Businesses",
    href: "/admin/businesses",
    icon: Building2,
    count: "Tenant Registry",
    description: "Manage tenant workspaces, verify business registrations, review KYC, and suspend/reinstate tenants.",
  },
  {
    title: "Marketplace API Health",
    href: "/admin/marketplaces",
    icon: Activity,
    count: "3 Channels",
    description: "Monitor approved marketplace adapter specifications across Amazon, Flipkart, and Meesho.",
  },
  {
    title: "Background Jobs & Sync Engine",
    href: "/admin/jobs",
    icon: Cpu,
    count: "Phase 4",
    description: "Audit cron job specifications, sync architecture, and error isolation queues.",
  },
  {
    title: "SaaS Plans & Entitlements",
    href: "/admin/plans",
    icon: Sliders,
    count: "Tier Catalog",
    description: "Configure workspace plan quotas, rate-limit buckets, marketplace channel allowances, and SKU ceilings.",
  },
  {
    title: "Platform-Wide Audit Trail",
    href: "/admin/audit-logs",
    icon: FileText,
    count: "Immutable",
    description: "Track sensitive administrative operations, role escalations, credential accesses, and security events.",
  },
  {
    title: "Platform Infrastructure Settings",
    href: "/admin/settings",
    icon: Settings,
    count: "Global Config",
    description: "Manage platform maintenance windows, global rate-limit policies, and statutory tax parameters.",
  },
];

export default function AdminDashboardClient() {
  return (
    <ContentContainer>
      <PageHeader
        title="Platform Administration Dashboard"
        description="Unified infrastructure oversight, multi-tenant workspace governance, and marketplace API gateway health."
        breadcrumbs={[{ label: "Platform Admin", href: "/admin" }, { label: "Overview" }]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href="/admin/jobs">
                <Activity className="mr-2 h-3.5 w-3.5 text-emerald-600" />
                System Health
              </Link>
            </Button>
            <Button size="sm" asChild>
              <Link href="/admin/businesses">
                <Building2 className="mr-2 h-3.5 w-3.5" />
                View Tenants
              </Link>
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        {/* Real-time Infrastructure Telemetry Strips */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            title="Tenant Isolation"
            value="Enforced"
            description="Server-verified TenantContext & workspaceId scoping"
            icon={ShieldCheck}
          />
          <StatCard
            title="Channel Adapters"
            value="3 Channels"
            description="Amazon, Flipkart, Meesho"
            icon={Radio}
          />
          <StatCard
            title="Sync & Queue Engine"
            value="Planned"
            description="Scheduled for Phase 4"
            icon={Clock}
          />
          <StatCard
            title="Security Sentinel"
            value="Active"
            description="RateLimit + Rolling Inactivity"
            icon={Lock}
          />
        </div>

        {/* Admin Navigation Hub */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {ADMIN_MODULE_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <Link
                key={card.href}
                href={card.href}
                className="group block"
              >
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
      </div>
    </ContentContainer>
  );
}
