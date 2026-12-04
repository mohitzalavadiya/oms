"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Building2, ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { SerializedAdminBusinessSummary } from "@/lib/admin/serializers";

interface AdminBusinessesClientProps {
  initialBusinesses: SerializedAdminBusinessSummary[];
}

const BUSINESS_STATUS_TABS = [
  { id: "all", label: "All Tenants" },
  { id: "ACTIVE", label: "Active" },
  { id: "SUSPENDED", label: "Suspended" },
];

export default function AdminBusinessesClient({
  initialBusinesses,
}: AdminBusinessesClientProps) {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const filteredBusinesses = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return initialBusinesses.filter((row) => {
      if (activeTab !== "all" && row.owner.status !== activeTab) {
        return false;
      }
      if (selectedStatus !== "all" && row.owner.status !== selectedStatus) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        row.workspaceId.toLowerCase().includes(query) ||
        row.name.toLowerCase().includes(query) ||
        (row.legalName ?? "").toLowerCase().includes(query) ||
        (row.gstin ?? "").toLowerCase().includes(query) ||
        row.owner.email.toLowerCase().includes(query) ||
        row.owner.fullName.toLowerCase().includes(query)
      );
    });
  }, [initialBusinesses, activeTab, selectedStatus, searchQuery]);

  const businessColumns: ColumnDef<SerializedAdminBusinessSummary>[] = [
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
      header: "Business Name",
      accessorKey: "name",
      cell: (row) => (
        <div>
          <span className="text-xs font-medium text-foreground block">
            {row.legalName ?? row.name}
          </span>
          <span className="text-[11px] text-muted-foreground">{row.name}</span>
        </div>
      ),
    },
    {
      header: "Owner Account",
      accessorKey: "owner",
      cell: (row) => (
        <div>
          <span className="text-xs font-medium text-foreground block">
            {row.owner.fullName}
          </span>
          <span className="text-[11px] text-muted-foreground">{row.owner.email}</span>
        </div>
      ),
    },
    {
      header: "GSTIN / State",
      accessorKey: "gstin",
      cell: (row) => (
        <div>
          <span className="font-mono text-xs text-foreground font-medium block">
            {row.gstin ?? "—"}
          </span>
          <span className="text-[11px] text-muted-foreground">{row.state ?? "—"}</span>
        </div>
      ),
    },
    {
      header: "Usage",
      accessorKey: "counts",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.counts.marketplaceAccounts} accts · {row.counts.orders} orders ·{" "}
          {row.counts.syncJobs} jobs
        </span>
      ),
    },
    {
      header: "Owner Status",
      accessorKey: "owner",
      cell: (row) => {
        const variant =
          row.owner.status === "ACTIVE"
            ? "success"
            : row.owner.status === "SUSPENDED"
            ? "destructive"
            : "warning";
        return <StatusBadge status={row.owner.status} variant={variant} />;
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
        description="Directory of registered merchant workspaces across the multi-tenant platform. Inspect tenant details and govern business owner status."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Businesses" },
        ]}
      />

      <div className="space-y-6">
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

        <SearchFilterBar
          searchPlaceholder="Search businesses by Workspace ID, Name, Owner Email, or GSTIN..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          statusOptions={[
            { value: "ACTIVE", label: "Active" },
            { value: "SUSPENDED", label: "Suspended" },
          ]}
        />

        <DataTable<SerializedAdminBusinessSummary>
          columns={businessColumns}
          data={filteredBusinesses}
          emptyMessage="No registered businesses matching filter"
          emptyDescription="Adjust your search or status filter, or wait for new merchant workspaces to register."
        />

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                  <Building2 className="h-4.5 w-4.5" />
                </div>
                <div>
                  <CardTitle>Tenant Governance Policy</CardTitle>
                  <CardDescription>
                    Every owner status change is audited with an immutable reason and platform admin actor ID.
                  </CardDescription>
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/admin/audit-logs">
                  View Audit Logs
                  <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                </Link>
              </Button>
            </div>
          </CardHeader>
        </Card>
      </div>
    </ContentContainer>
  );
}
