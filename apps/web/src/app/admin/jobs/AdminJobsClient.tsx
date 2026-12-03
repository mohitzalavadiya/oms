"use client";

import { RefreshCw, CheckCircle2 } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";

const CRON_JOBS = [
  {
    name: "Amazon Order Ingestion Poller",
    cron: "*/5 * * * *",
    description: "Scheduled polling of pending orders and order state changes across authorized Amazon SP-API accounts.",
    status: "PENDING",
    statusLabel: "Phase 4 Architecture",
    lastRun: "Pending Worker Deployment",
    avgDuration: "—",
  },
  {
    name: "Flipkart Order & Status Sync",
    cron: "*/5 * * * *",
    description: "Scheduled synchronization of Flipkart order states and dispatch manifest updates.",
    status: "PENDING",
    statusLabel: "Phase 4 Architecture",
    lastRun: "Pending Worker Deployment",
    avgDuration: "—",
  },
  {
    name: "Meesho Order Synchronization Worker",
    cron: "Scheduled / Event Poller",
    description: "Order ingest and catalog alignment worker (adapter specification pending official integration confirmation).",
    status: "PENDING",
    statusLabel: "Phase 4 Architecture",
    lastRun: "Pending Integration Confirmation",
    avgDuration: "—",
  },
  {
    name: "Available-to-Sell (ATS) Stock Broadcast",
    cron: "On Mutation + Periodic",
    description: "Dispatches stock level adjustments across connected marketplaces upon inventory mutations.",
    status: "PENDING",
    statusLabel: "Phase 4 Architecture",
    lastRun: "Pending Worker Deployment",
    avgDuration: "—",
  },
  {
    name: "Daily Settlement Report Ingestion",
    cron: "0 2 * * *",
    description: "Scheduled daily retrieval of remittance statements for automated 3-way financial reconciliation.",
    status: "PENDING",
    statusLabel: "Phase 4 Architecture",
    lastRun: "Pending Worker Deployment",
    avgDuration: "—",
  },
  {
    name: "AuthRateLimit Window Eviction Worker",
    cron: "*/15 * * * *",
    description: "Periodic eviction of expired IP and identifier rate limit records from PostgreSQL database.",
    status: "PENDING",
    statusLabel: "Phase 4 Architecture",
    lastRun: "Pending Worker Deployment",
    avgDuration: "—",
  },
];

export default function AdminJobsClient() {
  return (
    <ContentContainer>
      <PageHeader
        title="Background Jobs & Sync Engine"
        description="Monitor asynchronous cron dispatchers, queue workers, job latencies, and execution telemetry."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Background Jobs" },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              <RefreshCw className="mr-2 h-3.5 w-3.5" />
              Refresh Worker Status
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        {/* Workers Overview Card */}
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Scheduled Background Task Specifications</CardTitle>
                <CardDescription>Queue specifications and execution intervals defined for Phase 4 worker engine.</CardDescription>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono">
                <span className="h-2 w-2 rounded-full bg-amber-500"></span>
                <span>6 Job Profiles Configured</span>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            <div className="divide-y divide-border/60">
              {CRON_JOBS.map((job) => (
                <div key={job.name} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition-colors">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5">
                      <span className="font-semibold text-foreground text-xs">{job.name}</span>
                      <StatusBadge status={job.status} label={job.statusLabel} />
                    </div>
                    <p className="text-xs text-muted-foreground max-w-xl">{job.description}</p>
                    <div className="flex items-center gap-4 text-[11px] text-muted-foreground font-mono pt-0.5">
                      <span>Schedule: {job.cron}</span>
                      <span>Execution: {job.lastRun}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                    <Button size="sm" variant="outline" className="text-xs h-7.5 text-muted-foreground" disabled>
                      Scheduled (Phase 4)
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Dead Letter Queue Empty State */}
        <Card className="text-center p-8">
          <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center mx-auto mb-3 text-muted-foreground">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <h4 className="text-sm font-semibold text-foreground">Dead-Letter Queue (DLQ) Architecture</h4>
          <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto leading-relaxed">
            Poison messages, webhook parsing failures, and unrecoverable sync payloads will be isolated here with manual replay controls when the Phase 4 queue worker engine is active.
          </p>
        </Card>
      </div>
    </ContentContainer>
  );
}
