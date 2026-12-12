"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { FileText, ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { SerializedAdminRedactedAuditLogSummary } from "@/lib/admin/serializers";

interface AdminAuditLogsClientProps {
  initialLogs: SerializedAdminRedactedAuditLogSummary[];
}

const AUDIT_EVENT_TABS = [
  { id: "all", label: "All Audit Events" },
  { id: "ADMIN", label: "Admin Governance" },
  { id: "AUTH", label: "Auth & Security" },
  { id: "MARKETPLACE", label: "Marketplaces" },
  { id: "ORDER", label: "Orders & Fulfilment" },
];

export default function AdminAuditLogsClient({
  initialLogs,
}: AdminAuditLogsClientProps) {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const filteredLogs = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return initialLogs.filter((log) => {
      if (activeTab !== "all" && !log.action.toUpperCase().includes(activeTab)) {
        return false;
      }
      if (selectedStatus !== "all" && log.resource !== selectedStatus) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        log.action.toLowerCase().includes(query) ||
        log.resource.toLowerCase().includes(query) ||
        (log.resourceId ?? "").toLowerCase().includes(query) ||
        (log.workspaceId ?? "").toLowerCase().includes(query) ||
        (log.actorId ?? "").toLowerCase().includes(query)
      );
    });
  }, [initialLogs, activeTab, selectedStatus, searchQuery]);

  const resourceOptions = useMemo(() => {
    const unique = Array.from(new Set(initialLogs.map((log) => log.resource))).sort();
    return unique.map((resource) => ({ value: resource, label: resource }));
  }, [initialLogs]);

  const auditColumns: ColumnDef<SerializedAdminRedactedAuditLogSummary>[] = [
    {
      header: "Timestamp",
      accessorKey: "createdAt",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          {new Date(row.createdAt).toLocaleString()}
        </span>
      ),
    },
    {
      header: "Action",
      accessorKey: "action",
      cell: (row) => (
        <StatusBadge
          status={row.action}
          variant={row.action.includes("ADMIN") ? "warning" : "info"}
        />
      ),
    },
    {
      header: "Resource",
      accessorKey: "resource",
      cell: (row) => (
        <span className="text-xs font-mono text-foreground">
          {row.resource}
          {row.resourceId ? ` (${row.resourceId})` : ""}
        </span>
      ),
    },
    {
      header: "Workspace",
      accessorKey: "workspaceId",
      cell: (row) =>
        row.workspaceId ? (
          <Link
            href={`/admin/businesses/${row.workspaceId}`}
            className="text-xs font-mono text-primary hover:underline"
          >
            {row.workspaceId}
          </Link>
        ) : (
          <span className="text-xs font-mono text-muted-foreground">—</span>
        ),
    },
    {
      header: "Actor ID",
      accessorKey: "actorId",
      cell: (row) => (
        <span className="text-xs font-mono text-muted-foreground">
          {row.actorId ?? "system"}
        </span>
      ),
    },
    {
      header: "Metadata (Redacted)",
      accessorKey: "metadata",
      cell: (row) => (
        <span className="text-[11px] font-mono text-muted-foreground break-all line-clamp-2 max-w-xs block">
          {row.metadata ? JSON.stringify(row.metadata) : "—"}
        </span>
      ),
    },
  ];

  return (
    <ContentContainer>
      <PageHeader
        title="Platform Audit Trail"
        description="Immutable platform-wide administrative and operational activity ledger with sensitive fields redacted."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Audit Logs" },
        ]}
      />

      <div className="space-y-6">
        <div className="flex border-b border-border overflow-x-auto gap-1">
          {AUDIT_EVENT_TABS.map((tab) => (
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
          searchPlaceholder="Search audit trail by Action, Resource, Actor ID, or Workspace ID..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          statusOptions={resourceOptions}
        />

        <DataTable<SerializedAdminRedactedAuditLogSummary>
          columns={auditColumns}
          data={filteredLogs}
          emptyMessage="No audit log entries matching filter"
          emptyDescription="Administrative governance actions, auth events, and workspace mutations appear here."
        />

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                  <FileText className="h-4.5 w-4.5" />
                </div>
                <div>
                  <CardTitle>Immutable Audit Governance</CardTitle>
                  <CardDescription>
                    Audit records are append-only and automatically redact secret keys and credential payloads.
                  </CardDescription>
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/admin">
                  Return to Overview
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
