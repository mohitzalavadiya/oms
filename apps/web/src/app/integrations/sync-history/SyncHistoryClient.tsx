"use client";

import { useState } from "react";
import Link from "next/link";
import { RefreshCw, ArrowLeft, Activity, CheckCircle2, Zap, AlertTriangle, ArrowRight } from "lucide-react";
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

interface SyncJobRecord {
  id: string;
  jobId: string;
  channel: "AMAZON" | "FLIPKART" | "MEESHO";
  syncType: "ORDER_SYNC" | "INVENTORY_PUSH" | "LISTING_SYNC" | "SHIPMENT_SYNC" | "TOKEN_REFRESH";
  recordsCount: number;
  durationMs: number;
  triggerSource: "WEBHOOK" | "SCHEDULED_CRON" | "MANUAL_DISPATCH";
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  timestamp: string;
}

const SYNC_STATUS_TABS = [
  { id: "all", label: "All Sync Jobs" },
  { id: "ORDER_SYNC", label: "Order Sync" },
  { id: "INVENTORY_PUSH", label: "Inventory Push" },
  { id: "LISTING_SYNC", label: "Listing Sync" },
  { id: "SHIPMENT_SYNC", label: "Shipment Sync" },
  { id: "FAILED", label: "Failed" },
];

export default function SyncHistoryClient() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const syncColumns: ColumnDef<SyncJobRecord>[] = [
    {
      header: "Job Execution ID",
      accessorKey: "jobId",
      cell: (row) => (
        <div className="font-mono text-xs font-semibold text-primary">
          {row.jobId}
        </div>
      ),
    },
    {
      header: "Channel",
      accessorKey: "channel",
      cell: (row) => (
        <span className="text-xs font-medium text-foreground">
          {row.channel === "AMAZON" ? "Amazon" : row.channel === "FLIPKART" ? "Flipkart" : "Meesho"}
        </span>
      ),
    },
    {
      header: "Job Scope",
      accessorKey: "syncType",
      cell: (row) => {
        const labels: Record<string, string> = {
          ORDER_SYNC: "Order Sync",
          INVENTORY_PUSH: "Inventory Push",
          LISTING_SYNC: "Listing Sync",
          SHIPMENT_SYNC: "Shipment Sync",
          TOKEN_REFRESH: "Token Refresh",
        };
        return <span className="text-xs font-medium text-foreground">{labels[row.syncType] || row.syncType}</span>;
      },
    },
    {
      header: "Payload Records",
      accessorKey: "recordsCount",
      cell: (row) => (
        <span className="font-mono text-xs text-foreground">{row.recordsCount} items</span>
      ),
    },
    {
      header: "Latency",
      accessorKey: "durationMs",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.durationMs}ms</span>
      ),
    },
    {
      header: "Trigger Origin",
      accessorKey: "triggerSource",
      cell: (row) => {
        const labels: Record<string, string> = {
          WEBHOOK: "Inbound Webhook",
          SCHEDULED_CRON: "Automated Polling",
          MANUAL_DISPATCH: "User Triggered",
        };
        return <span className="text-xs text-muted-foreground">{labels[row.triggerSource] || row.triggerSource}</span>;
      },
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
      header: "Timestamp",
      accessorKey: "timestamp",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.timestamp}</span>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Marketplace Synchronization Audit Log"
          description="Real-time timeline of API requests, webhook deliveries, inventory synchronization payloads, and rate limit telemetry."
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
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                Trigger Sync (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Sync Telemetry Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Sync Jobs (24h)"
              value="0"
              description="Total API dispatches recorded"
              icon={Activity}
            />
            <StatCard
              title="Execution Success"
              value="100%"
              description="Zero critical pipeline errors"
              icon={CheckCircle2}
            />
            <StatCard
              title="Average Latency"
              value="0ms"
              description="Payload round-trip response"
              icon={Zap}
            />
            <StatCard
              title="Rate Throttled (429)"
              value="0"
              description="Handled with exponential backoff"
              icon={AlertTriangle}
            />
          </div>

          {/* Status Navigation Tabs */}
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

          {/* Search and Filter Bar */}
          <SearchFilterBar
            searchPlaceholder="Search audit log by Job ID, Payload SKU, or Error Message..."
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

          {/* Operational DataTable */}
          <DataTable<SyncJobRecord>
            columns={syncColumns}
            data={[]}
            emptyMessage="No marketplace sync jobs run yet"
            emptyDescription="Sync jobs will record execution timelines, payload counts, latency, and response status codes once your marketplace accounts are connected."
          />

          {/* Sync Engine Architecture Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                    <Activity className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <CardTitle>Sync Dispatcher & Channel Telemetry Engine</CardTitle>
                    <CardDescription>
                      Fault-tolerant background sync queues with jittered exponential backoff and payload replay.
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
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Microsecond Audit Trails</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Captures full HTTP request headers, response payload bodies, and network timing for Amazon SP-API and Flipkart endpoints.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Adaptive Rate Throttling</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Dynamically respects Amazon leaky-bucket token quotas and Flipkart rate limits to prevent account suspension.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Dead-Letter Queue (DLQ)</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Isolates corrupt or schema-invalid payloads without blocking downstream order processing pipelines.
                  </span>
                </div>
                <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                  <span className="font-semibold text-foreground block mb-1">Token Expiration Sentinel</span>
                  <span className="text-muted-foreground leading-relaxed">
                    Monitors OAuth refresh token lifespans and alerts 7 days before authorization credentials expire.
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
