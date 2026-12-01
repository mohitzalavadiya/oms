"use client";

import { useState } from "react";
import Link from "next/link";
import { Building2, ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface AdminBusinessRecord {
  id: string;
  workspaceId: string;
  legalName: string;
  slug: string;
  ownerEmail: string;
  gstin: string;
  planTier: string;
  channelCount: number;
  status: "ACTIVE" | "PROVISIONING" | "SUSPENDED";
  createdAt: string;
}

const BUSINESS_STATUS_TABS = [
  { id: "all", label: "All Tenants" },
  { id: "active", label: "Active" },
  { id: "provisioning", label: "Provisioning" },
  { id: "suspended", label: "Suspended" },
];

export default function AdminBusinessesPage() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  const businessColumns: ColumnDef<AdminBusinessRecord>[] = [
    {
      header: "Workspace ID",
      accessorKey: "workspaceId",
      cell: (row) => (
        <div className="font-mono text-xs font-semibold text-primary">
          <Link href={`/admin/businesses/${row.workspaceId}`} className="hover:underline">
            {row.workspaceId}
          </Link>
        </div>
      ),
    },
    {
      header: "Business Legal Name",
      accessorKey: "legalName",
      cell: (row) => (
        <div>
          <span className="text-xs font-medium text-foreground block">{row.legalName}</span>
          <span className="text-[11px] text-muted-foreground font-mono">{row.slug}</span>
        </div>
      ),
    },
    {
      header: "Owner Account",
      accessorKey: "ownerEmail",
      cell: (row) => (
        <span className="text-xs text-muted-foreground">{row.ownerEmail}</span>
      ),
    },
    {
      header: "GSTIN",
      accessorKey: "gstin",
      cell: (row) => (
        <span className="font-mono text-xs text-foreground font-medium">{row.gstin || "—"}</span>
      ),
    },
    {
      header: "Plan Tier",
      accessorKey: "planTier",
      cell: (row) => (
        <span className="text-xs text-foreground">{row.planTier}</span>
      ),
    },
    {
      header: "Marketplaces",
      accessorKey: "channelCount",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.channelCount} / 3</span>
      ),
    },
    {
      header: "Tenant Status",
      accessorKey: "status",
      cell: (row) => {
        const variant =
          row.status === "ACTIVE"
            ? "success"
            : row.status === "SUSPENDED"
            ? "destructive"
            : "warning";
        return <StatusBadge status={row.status} variant={variant} />;
      },
    },
    {
      header: "Actions",
      accessorKey: "id",
      cell: (row) => (
        <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs">
          <Link href={`/admin/businesses/${row.workspaceId}`}>
            Inspect
            <ArrowRight className="ml-1 h-3 w-3" />
          </Link>
        </Button>
      ),
    },
  ];

  return (
    <ContentContainer>
      <PageHeader
        title="Businesses & Workspaces"
        description="Directory of registered merchant workspaces across the multi-tenant SaaS platform. Audit tenant health, business verification, and plan quotas."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Businesses" },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              Export Tenant Registry
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        {/* Status Navigation Tabs */}
        <div className="flex border-b border-border overflow-x-auto gap-1">
          {BUSINESS_STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "px-3.5 py-2 text-xs font-medium border-b-2 whitespace-nowrap transition-colors",
                activeTab === tab.id
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Filter Bar */}
        <SearchFilterBar
          searchPlaceholder="Search businesses by Name, Slug, Workspace ID, or GSTIN..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          statusOptions={[
            { value: "all", label: "All Account Statuses" },
            { value: "active", label: "Active" },
            { value: "pending_verification", label: "Pending KYC Verification" },
            { value: "suspended", label: "Suspended" },
          ]}
        />

        {/* Operational DataTable */}
        <DataTable<AdminBusinessRecord>
          columns={businessColumns}
          data={[]}
          emptyMessage="No registered businesses matching filter"
          emptyDescription="Tenant records are created automatically when business owners register and complete initial workspace provisioning."
        />

        {/* Multi-Tenant Governance Guard Card */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                  <Building2 className="h-4.5 w-4.5" />
                </div>
                <div>
                  <CardTitle>Tenant Directory Governance Engine</CardTitle>
                  <CardDescription>
                    Strict single-business-owner workspace isolation with KYC verification audits.
                  </CardDescription>
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/admin/audit-logs">
                  View Security Audit Logs
                  <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                </Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">Strict RLS Isolation</span>
                <span className="text-muted-foreground leading-relaxed">
                  Single Business Owner to workspace mapping with strictly enforced PostgreSQL tenant boundaries.
                </span>
              </div>
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">KYC Tax Compliance</span>
                <span className="text-muted-foreground leading-relaxed">
                  Verification audits for GSTIN, PAN, and registered corporate addresses prior to live marketplace sync.
                </span>
              </div>
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">Administrative Controls</span>
                <span className="text-muted-foreground leading-relaxed">
                  One-click workspace freeze and reactivation controls for non-payment or platform policy violations.
                </span>
              </div>
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">Quota Telemetry</span>
                <span className="text-muted-foreground leading-relaxed">
                  Real-time monitoring of monthly order consumption, API rate usage, and master SKU counts.
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </ContentContainer>
  );
}
