"use client";

import { useState } from "react";
import Link from "next/link";
import { FileText, Download, ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface AdminAuditLogRecord {
  id: string;
  timestamp: string;
  eventType: string;
  actor: string;
  ipAddress: string;
  targetResource: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
  result: "SUCCESS" | "BLOCKED" | "FAILED";
}

const AUDIT_EVENT_TABS = [
  { id: "all", label: "All Audit Events" },
  { id: "auth", label: "Auth & Security" },
  { id: "tenant", label: "Tenant Administration" },
  { id: "integration", label: "Credential Vault Access" },
  { id: "rate_limit", label: "Rate Limit Violations" },
];

export default function AdminAuditLogsClient() {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");

  const auditColumns: ColumnDef<AdminAuditLogRecord>[] = [
    {
      header: "Timestamp",
      accessorKey: "timestamp",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.timestamp}</span>
      ),
    },
    {
      header: "Event Type",
      accessorKey: "eventType",
      cell: (row) => (
        <span className="text-xs font-medium text-foreground">{row.eventType}</span>
      ),
    },
    {
      header: "Actor / Identity",
      accessorKey: "actor",
      cell: (row) => (
        <span className="text-xs font-mono text-muted-foreground">{row.actor}</span>
      ),
    },
    {
      header: "IP Address",
      accessorKey: "ipAddress",
      cell: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.ipAddress}</span>
      ),
    },
    {
      header: "Target Resource",
      accessorKey: "targetResource",
      cell: (row) => (
        <span className="text-xs font-mono text-foreground">{row.targetResource}</span>
      ),
    },
    {
      header: "Severity",
      accessorKey: "severity",
      cell: (row) => {
        const variant =
          row.severity === "CRITICAL"
            ? "destructive"
            : row.severity === "WARNING"
            ? "warning"
            : "info";
        return <StatusBadge status={row.severity} variant={variant} />;
      },
    },
    {
      header: "Action Result",
      accessorKey: "result",
      cell: (row) => {
        const variant =
          row.result === "SUCCESS"
            ? "success"
            : row.result === "BLOCKED"
            ? "warning"
            : "destructive";
        return <StatusBadge status={row.result} variant={variant} />;
      },
    },
  ];

  return (
    <ContentContainer>
      <PageHeader
        title="Platform Audit Trail"
        description="Immutable administrative activity ledger. Tracks security events, rate limit breaches, credential rotations, and tenant lifecycle changes."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Audit Logs" },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              <Download className="mr-2 h-3.5 w-3.5" />
              Export SIEM Audit Logs
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        {/* Navigation Tabs */}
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

        {/* Filter Bar */}
        <SearchFilterBar
          searchPlaceholder="Search audit trail by User ID, IP Address, Action, or Workspace ID..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          statusOptions={[
            { value: "INFO", label: "Info (Normal Operation)" },
            { value: "WARNING", label: "Warning (Rate Limit / Retry)" },
            { value: "CRITICAL", label: "Critical (Security Event / Auth Failure)" },
          ]}
        />

        {/* Operational DataTable */}
        <DataTable<AdminAuditLogRecord>
          columns={auditColumns}
          data={[]}
          emptyMessage="No security audit violations logged"
          emptyDescription="Administrative actions, tenant workspace provisioning events, and credential access logs stream to this immutable audit ledger."
        />

        {/* Security Audit Architecture Card */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                  <FileText className="h-4.5 w-4.5" />
                </div>
                <div>
                  <CardTitle>Immutable Security Telemetry Ledger</CardTitle>
                  <CardDescription>
                    Tamper-proof SIEM logging with IP attribution and rate-limit breach detection.
                  </CardDescription>
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/admin">
                  Return to Dashboard
                  <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                </Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">Append-Only Audit Log</span>
                <span className="text-muted-foreground leading-relaxed">
                  Cryptographically verified event timestamps with exact IP address and user-agent client headers.
                </span>
              </div>
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">Secret Access Auditing</span>
                <span className="text-muted-foreground leading-relaxed">
                  Every decrypt operation on Amazon SP-API and Flipkart OAuth credentials is permanently attributed.
                </span>
              </div>
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">AuthRateLimit Breaches</span>
                <span className="text-muted-foreground leading-relaxed">
                  Tracks brute-force login attempts and automatically enforces exponential IP cooldown periods.
                </span>
              </div>
              <div className="p-3 rounded-md bg-muted/40 border border-border/60">
                <span className="font-semibold text-foreground block mb-1">SIEM Export Integration</span>
                <span className="text-muted-foreground leading-relaxed">
                  Stream formatted JSON audit records directly into external SOC tools (Datadog, Splunk, Elastic).
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </ContentContainer>
  );
}
