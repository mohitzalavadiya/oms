"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ShieldAlert, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { setBusinessOwnerStatusAdminAction } from "@/actions/admin";
import type { SerializedAdminBusinessDetail } from "@/lib/admin/serializers";

interface AdminBusinessDetailClientProps {
  initialDetail: SerializedAdminBusinessDetail;
}

export default function AdminBusinessDetailClient({
  initialDetail,
}: AdminBusinessDetailClientProps) {
  const router = useRouter();
  const [detail, setDetail] = useState(initialDetail);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const isSuspended = detail.owner.status === "SUSPENDED";
  const targetNextStatus: "ACTIVE" | "SUSPENDED" = isSuspended ? "ACTIVE" : "SUSPENDED";

  async function handleConfirmStatusChange() {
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
      const result = await setBusinessOwnerStatusAdminAction({
        targetUserId: detail.owner.id,
        nextUserStatus: targetNextStatus,
        reason: trimmedReason,
      });

      if (!result.success || !result.data) {
        setFeedback({
          type: "error",
          text: result.error ?? "Failed to update business owner status.",
        });
        return;
      }

      setDetail((prev) => ({
        ...prev,
        owner: {
          ...prev.owner,
          status: result.data!.nextUserStatus,
        },
      }));
      setReason("");
      setConfirmOpen(false);
      setFeedback({
        type: "success",
        text: result.message ?? `Owner status updated to ${result.data.nextUserStatus}.`,
      });
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <ContentContainer>
      <PageHeader
        title={detail.legalName ?? detail.name}
        description={`Workspace ID: ${detail.workspaceId}`}
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Businesses", href: "/admin/businesses" },
          { label: detail.workspaceId },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href="/admin/businesses">
                <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                Back to Businesses
              </Link>
            </Button>
            <Button
              size="sm"
              variant={isSuspended ? "default" : "destructive"}
              onClick={() => {
                setConfirmOpen((prev) => !prev);
                setFeedback(null);
              }}
              disabled={pending}
            >
              {isSuspended ? (
                <>
                  <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                  Reinstate Owner
                </>
              ) : (
                <>
                  <ShieldAlert className="mr-1.5 h-3.5 w-3.5" />
                  Suspend Owner
                </>
              )}
            </Button>
          </div>
        }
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

        {confirmOpen && (
          <Card className="border-amber-500/40">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                Confirm Owner Status Change ({detail.owner.status} → {targetNextStatus})
              </CardTitle>
              <CardDescription className="text-xs">
                This action updates {detail.owner.email} and writes an immutable entry to AuditLog.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <label
                  htmlFor="owner-governance-reason"
                  className="block text-xs font-medium text-foreground mb-1"
                >
                  Governance Reason (required, 3–500 characters)
                </label>
                <input
                  id="owner-governance-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., Policy review completed or KYC suspension"
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
                  disabled={pending}
                />
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant={isSuspended ? "default" : "destructive"}
                  onClick={handleConfirmStatusChange}
                  disabled={pending}
                >
                  {pending ? "Updating..." : `Confirm ${targetNextStatus}`}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmOpen(false)}
                  disabled={pending}
                >
                  Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Workspace Profile</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Workspace Name</span>
                <span className="font-medium text-foreground">{detail.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Legal Name</span>
                <span className="font-medium text-foreground">{detail.legalName ?? "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">GSTIN</span>
                <span className="font-mono text-foreground">{detail.gstin ?? "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Location</span>
                <span className="text-foreground">
                  {[detail.city, detail.state, detail.pincode].filter(Boolean).join(", ") || "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Currency / Timezone</span>
                <span className="font-mono text-foreground">
                  {detail.currency} · {detail.timezone}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">Business Owner &amp; Usage</CardTitle>
                <StatusBadge
                  status={detail.owner.status}
                  variant={detail.owner.status === "ACTIVE" ? "success" : "destructive"}
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Owner</span>
                <span className="font-medium text-foreground">{detail.owner.fullName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Email</span>
                <span className="font-mono text-foreground">{detail.owner.email}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Orders / Shipments</span>
                <span className="font-mono text-foreground">
                  {detail.counts.orders} / {detail.counts.shipments}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Marketplace Accounts</span>
                <span className="font-mono text-foreground">
                  {detail.counts.marketplaceAccounts}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Sync Jobs</span>
                <span className="font-mono text-foreground">{detail.counts.syncJobs}</span>
              </div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="pb-3 border-b border-border">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-sm">Marketplace Accounts (Redacted)</CardTitle>
                <CardDescription className="text-xs">
                  Connected channels scoped to this workspace
                </CardDescription>
              </div>
              <Button variant="ghost" size="sm" asChild className="text-xs h-7">
                <Link href="/admin/marketplaces">Govern Accounts</Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {detail.marketplaceAccounts.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                No marketplace accounts connected for this workspace.
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {detail.marketplaceAccounts.map((acct) => (
                  <div key={acct.id} className="p-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-medium text-foreground">
                        {acct.displayName} ({acct.channel})
                      </div>
                      <div className="text-[11px] font-mono text-muted-foreground">
                        Seller: {acct.externalSellerId} · Active: {String(acct.isActive)} · Sync:{" "}
                        {String(acct.syncEnabled)}
                      </div>
                    </div>
                    <StatusBadge
                      status={acct.status}
                      variant={acct.status === "CONNECTED" ? "success" : "warning"}
                    />
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3 border-b border-border">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-sm">Recent Sync Jobs</CardTitle>
                <CardDescription className="text-xs">
                  Latest 25 background sync jobs for this workspace
                </CardDescription>
              </div>
              <Button variant="ghost" size="sm" asChild className="text-xs h-7">
                <Link href="/admin/jobs">Open Jobs Console</Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {detail.recentSyncJobs.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                No sync jobs recorded for this workspace.
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {detail.recentSyncJobs.map((job) => (
                  <div key={job.id} className="p-3.5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-medium text-foreground truncate">
                        {job.jobType} · {job.id}
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        Attempts: {job.attempts}/{job.maxAttempts}
                        {job.lastError ? ` · Error: ${job.lastError}` : ""}
                      </div>
                    </div>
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
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </ContentContainer>
  );
}
