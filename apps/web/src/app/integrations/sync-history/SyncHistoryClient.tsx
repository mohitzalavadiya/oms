"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Activity, CheckCircle2, Clock, AlertTriangle, ArrowRight } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { SerializedSyncHistoryJob } from "../types";

interface SyncHistoryClientProps {
  jobs: readonly SerializedSyncHistoryJob[];
}

const SYNC_STATUS_TABS = [
  { id: "all", label: "All Sync Jobs" },
  { id: "TOKEN_REFRESH", label: "Token Refresh" },
  { id: "ORDER_SYNC", label: "Order Sync" },
  { id: "INVENTORY_PUSH", label: "Inventory Push" },
  { id: "LISTING_SYNC", label: "Listing Sync" },
  { id: "SHIPMENT_SYNC", label: "Shipment Sync" },
  { id: "FAILED", label: "Failed" },
];

function formatDuration(startedAt: string | null, completedAt: string | null): string {
  if (!startedAt || !completedAt) {
    return "—";
  }
  const ms = new Date(completedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) {
    return `${ms}ms`;
  }
  return `${(ms / 1000).toFixed(2)}s`;
}

export default function SyncHistoryClient({ jobs }: SyncHistoryClientProps) {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const stats = useMemo(() => {
    let completed = 0;
    let active = 0;
    let failedOrCancelled = 0;
    for (const job of jobs) {
      if (job.status === "COMPLETED") completed += 1;
      else if (job.status === "QUEUED" || job.status === "RUNNING") active += 1;
      else if (job.status === "FAILED" || job.status === "CANCELLED") failedOrCancelled += 1;
    }
    return {
      total: jobs.length,
      completed,
      active,
      failedOrCancelled,
    };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      if (activeTab === "FAILED") {
        if (job.status !== "FAILED") return false;
      } else if (activeTab !== "all" && job.jobType !== activeTab) {
        return false;
      }
      if (selectedChannel !== "all" && job.channel !== selectedChannel) {
        return false;
      }
      if (selectedStatus !== "all" && job.status !== selectedStatus) {
        return false;
      }
      if (q) {
        const hay = `${job.id} ${job.displayName ?? ""} ${job.jobType} ${job.lastError ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [jobs, activeTab, searchQuery, selectedChannel, selectedStatus]);

  const syncColumns: ColumnDef<SerializedSyncHistoryJob>[] = [
    {
      header: "Job ID",
      accessorKey: "id",
      cell: (row) => (
        <div className="font-mono text-xs font-semibold text-primary">
          {row.id}
        </div>
      ),
    },
    {
      header: "Channel / Account",
      accessorKey: "channel",
      cell: (row) => (
        <div className="text-xs">
          <span className="font-medium text-foreground block">
            {row.channel === "AMAZON"
              ? "Amazon India"
              : row.channel === "FLIPKART"
              ? "Flipkart"
              : row.channel === "MEESHO"
              ? "Meesho"
              : "—"}
          </span>
          {row.displayName && (
            <span className="text-[11px] text-muted-foreground">{row.displayName}</span>
          )}
        </div>
      ),
    },
    {
      header: "Job Type",
      accessorKey: "jobType",
      cell: (row) => (
        <span className="text-xs font-medium text-foreground">{row.jobType}</span>
      ),
    },
    {
      header: "Attempts",
      accessorKey: "attempts",
      cell: (row) => (
        <span className="font-mono text-xs text-foreground">
          {row.attempts}/{row.maxAttempts}
        </span>
      ),
    },
    {
      header: "Duration",
      accessorKey: "completedAt",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDuration(row.startedAt, row.completedAt)}
        </span>
      ),
    },
    {
      header: "Status",
      accessorKey: "status",
      cell: (row) => {
        const variant =
          row.status === "COMPLETED"
            ? "success"
            : row.status === "FAILED" || row.status === "CANCELLED"
            ? "destructive"
            : row.status === "RUNNING"
            ? "info"
            : "warning";
        return <StatusBadge status={row.status} variant={variant} />;
      },
    },
    {
      header: "Scheduled At",
      accessorKey: "scheduledAt",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          {new Date(row.scheduledAt).toLocaleString()}
        </span>
      ),
    },
    {
      header: "Diagnostics",
      accessorKey: "lastError",
      cell: (row) => {
        if (row.lastError) {
          return (
            <span className="text-xs text-red-700 truncate max-w-[240px] block" title={row.lastError}>
              {row.lastError}
            </span>
          );
        }
        if (row.status === "COMPLETED" && row.resultSummary) {
          const s = row.resultSummary;
          return (
            <span className="font-mono text-xs text-slate-700">
              {s.ordersProcessed ?? 0} orders · {s.pagesFetched ?? 0}p/{s.chunksCompleted ?? 0}c
              {s.cancelledCount ? ` · ${s.cancelledCount} cancelled` : ""}
            </span>
          );
        }
        return <span className="text-xs text-muted-foreground">—</span>;
      },
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Marketplace Sync History"
          description="Workspace-scoped marketplace synchronization jobs, execution attempts, durations, and redacted diagnostics."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Integrations", href: "/integrations" },
            { label: "Sync History" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/integrations">
                  <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                  Back to Integrations
                </Link>
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Total Sync Jobs"
              value={String(stats.total)}
              description="Recent workspace sync jobs"
              icon={Activity}
            />
            <StatCard
              title="Completed"
              value={String(stats.completed)}
              description="Finished successfully"
              icon={CheckCircle2}
            />
            <StatCard
              title="Queued / Running"
              value={String(stats.active)}
              description="Pending or active execution"
              icon={Clock}
            />
            <StatCard
              title="Failed / Cancelled"
              value={String(stats.failedOrCancelled)}
              description="Requires inspection or disconnected"
              icon={AlertTriangle}
            />
          </div>

          <div className="flex border-b border-border overflow-x-auto gap-1">
            {SYNC_STATUS_TABS.map((tab) => (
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
            searchPlaceholder="Search sync history by Job ID, Account Name, Job Type, or Error..."
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            selectedChannel={selectedChannel}
            onChannelChange={setSelectedChannel}
            selectedStatus={selectedStatus}
            onStatusChange={setSelectedStatus}
            statusOptions={[
              { value: "QUEUED", label: "Queued" },
              { value: "RUNNING", label: "Running" },
              { value: "COMPLETED", label: "Completed" },
              { value: "FAILED", label: "Failed" },
              { value: "CANCELLED", label: "Cancelled" },
            ]}
          />

          <DataTable<SerializedSyncHistoryJob>
            columns={syncColumns}
            data={[...filteredJobs]}
            emptyMessage="No marketplace sync jobs recorded"
            emptyDescription="Sync job history will appear here when workspace marketplace jobs are queued or executed."
          />

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                    <Activity className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <CardTitle>Background Sync Execution Policy</CardTitle>
                    <CardDescription>
                      Jobs execute in the isolated background worker using fenced leases and exponential retry backoff.
                    </CardDescription>
                  </div>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link href="/integrations">
                    Configure Channels
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Redacted Diagnostics</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Job diagnostics never expose OAuth tokens, client secrets, or encrypted credential payloads.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Lease-Fenced Worker</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Each job execution is protected by PostgreSQL row locks and monotonic lease generations.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Dormant Adapter Safety</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Future adapter jobs remain safely queued until channel authentication and adapters are enabled.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
