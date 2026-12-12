"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, CheckCircle2, RotateCcw } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { cancelSyncJobAdminAction, requeueSyncJobAdminAction } from "@/actions/admin";
import type {
  SerializedAdminRedactedSyncJobSummary,
  SerializedAdminRedactedWebhookEventSummary,
} from "@/lib/admin/serializers";

interface AdminJobsClientProps {
  initialJobs: SerializedAdminRedactedSyncJobSummary[];
  initialWebhookEvents: SerializedAdminRedactedWebhookEventSummary[];
}

export default function AdminJobsClient({
  initialJobs,
  initialWebhookEvents,
}: AdminJobsClientProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"jobs" | "webhooks">("jobs");
  const [jobs, setJobs] = useState(initialJobs);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [jobActionTarget, setJobActionTarget] = useState<{
    job: SerializedAdminRedactedSyncJobSummary;
    mode: "cancel" | "requeue";
  } | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const filteredJobs = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      if (selectedStatus !== "all" && job.status !== selectedStatus) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        job.id.toLowerCase().includes(query) ||
        job.workspaceId.toLowerCase().includes(query) ||
        job.jobType.toLowerCase().includes(query) ||
        job.marketplaceAccountId.toLowerCase().includes(query)
      );
    });
  }, [jobs, searchQuery, selectedStatus]);

  async function handleConfirmJobAction() {
    if (!jobActionTarget) return;
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setFeedback({
        type: "error",
        text: "Please enter a governance reason of at least 3 characters.",
      });
      return;
    }

    setPending(true);
    setFeedback(null);
    try {
      const result =
        jobActionTarget.mode === "cancel"
          ? await cancelSyncJobAdminAction({
              syncJobId: jobActionTarget.job.id,
              reason: trimmedReason,
            })
          : await requeueSyncJobAdminAction({
              syncJobId: jobActionTarget.job.id,
              reason: trimmedReason,
            });

      if (!result.success || !result.data) {
        setFeedback({
          type: "error",
          text: result.error ?? `Failed to ${jobActionTarget.mode} sync job.`,
        });
        return;
      }

      setJobs((prev) =>
        prev.map((item) => (item.id === result.data!.id ? result.data! : item))
      );
      setJobActionTarget(null);
      setReason("");
      setFeedback({
        type: "success",
        text: result.message ?? `Sync job ${jobActionTarget.mode}led.`,
      });
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <ContentContainer>
      <PageHeader
        title="Sync Jobs & Webhook Diagnostics"
        description="Inspect redacted MarketplaceSyncJob and WebhookEvent records across tenants. Cancel pending/running jobs or requeue failed/cancelled jobs."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Jobs & Webhooks" },
        ]}
      />

      <div className="space-y-6">
        {feedback && (
          <div
            className={`rounded-md border px-4 py-3 text-xs ${
              feedback.type === "success"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-destructive/40 bg-destructive/10 text-destructive"
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="flex border-b border-border gap-1">
          <button
            onClick={() => setActiveTab("jobs")}
            className={cn(
              "px-3.5 py-2 text-xs font-medium border-b-2 transition-colors",
              activeTab === "jobs"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            Sync Jobs ({jobs.length})
          </button>
          <button
            onClick={() => setActiveTab("webhooks")}
            className={cn(
              "px-3.5 py-2 text-xs font-medium border-b-2 transition-colors",
              activeTab === "webhooks"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            Webhook Events ({initialWebhookEvents.length})
          </button>
        </div>

        {activeTab === "jobs" && (
          <>
            <SearchFilterBar
              searchPlaceholder="Search by Job ID, Workspace ID, Job Type, or Account ID..."
              searchValue={searchQuery}
              onSearchChange={setSearchQuery}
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

            {jobActionTarget && (
              <Card className="border-amber-500/40">
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">
                    Confirm {jobActionTarget.mode === "cancel" ? "Cancel" : "Requeue"} Sync Job:{" "}
                    {jobActionTarget.job.id}
                  </CardTitle>
                  <CardDescription className="text-xs">
                    {jobActionTarget.job.jobType} · Workspace {jobActionTarget.job.workspaceId}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div>
                    <label htmlFor="job-governance-reason" className="block font-medium mb-1">
                      Governance Reason (required, 3–500 characters)
                    </label>
                    <input
                      id="job-governance-reason"
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g., Operator requested retry after credential refresh"
                      disabled={pending}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant={jobActionTarget.mode === "cancel" ? "destructive" : "default"}
                      onClick={handleConfirmJobAction}
                      disabled={pending}
                    >
                      {pending
                        ? "Processing..."
                        : jobActionTarget.mode === "cancel"
                        ? "Confirm Cancel"
                        : "Confirm Requeue"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setJobActionTarget(null)}
                      disabled={pending}
                    >
                      Dismiss
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardContent className="p-0">
                {filteredJobs.length === 0 ? (
                  <div className="p-8 text-center">
                    <CheckCircle2 className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                    <h4 className="text-sm font-semibold text-foreground">No sync jobs found</h4>
                    <p className="text-xs text-muted-foreground mt-1">
                      No MarketplaceSyncJob rows match your current filter.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-border/60">
                    {filteredJobs.map((job) => {
                      const canCancel = job.status === "QUEUED" || job.status === "RUNNING";
                      const canRequeue = job.status === "FAILED" || job.status === "CANCELLED";
                      return (
                        <div
                          key={job.id}
                          className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2.5 flex-wrap">
                              <span className="font-mono font-semibold text-foreground text-xs">
                                {job.jobType}
                              </span>
                              <StatusBadge
                                status={job.status}
                                variant={
                                  job.status === "COMPLETED"
                                    ? "success"
                                    : job.status === "FAILED"
                                    ? "destructive"
                                    : "warning"
                                }
                              />
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {job.id}
                              </span>
                            </div>
                            <div className="text-[11px] text-muted-foreground font-mono">
                              Workspace:{" "}
                              <Link
                                href={`/admin/businesses/${job.workspaceId}`}
                                className="text-primary hover:underline"
                              >
                                {job.workspaceId}
                              </Link>{" "}
                              · Attempts: {job.attempts}/{job.maxAttempts} · Lease gen:{" "}
                              {job.leaseGeneration}
                            </div>
                            {job.lastError && (
                              <div className="text-[11px] text-destructive font-mono break-all">
                                Error (Redacted): {job.lastError}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {canCancel && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-xs h-7.5"
                                onClick={() => {
                                  setJobActionTarget({ job, mode: "cancel" });
                                  setReason("");
                                  setFeedback(null);
                                }}
                              >
                                <Ban className="mr-1 h-3 w-3" />
                                Cancel
                              </Button>
                            )}
                            {canRequeue && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-xs h-7.5"
                                onClick={() => {
                                  setJobActionTarget({ job, mode: "requeue" });
                                  setReason("");
                                  setFeedback(null);
                                }}
                              >
                                <RotateCcw className="mr-1 h-3 w-3" />
                                Requeue
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}

        {activeTab === "webhooks" && (
          <Card>
            <CardHeader className="border-b border-border pb-3">
              <CardTitle className="text-sm">Recent Webhook Events (Redacted)</CardTitle>
              <CardDescription className="text-xs">
                Read-only webhook delivery and resolution diagnostics across tenants
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {initialWebhookEvents.length === 0 ? (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  No webhook events recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {initialWebhookEvents.map((event) => (
                    <div key={event.id} className="p-4 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-semibold text-foreground">
                          {event.channel} · {event.eventType}
                        </span>
                        <StatusBadge
                          status={event.resolutionStatus}
                          variant={
                            event.resolutionStatus === "RESOLVED"
                              ? "success"
                              : event.resolutionStatus === "FAILED" ||
                                event.resolutionStatus === "UNRESOLVED_NO_DEDUP"
                              ? "destructive"
                              : "warning"
                          }
                        />
                      </div>
                      <div className="text-[11px] font-mono text-muted-foreground">
                        ID: {event.id} · Sig verified: {String(event.signatureVerified)} ·
                        Received: {new Date(event.receivedAt).toLocaleString()}
                      </div>
                      {event.errorMessage && (
                        <div className="text-[11px] font-mono text-destructive break-all">
                          Error (Redacted): {event.errorMessage}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </ContentContainer>
  );
}
