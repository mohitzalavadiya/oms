"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  History,
  Lock,
  PowerOff,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  disconnectMarketplaceAction,
  enqueueAmazonOrderSyncAction,
  initiateAmazonOAuthAction,
  toggleMarketplaceSyncAction,
  verifyAmazonConnectionAction,
} from "@/actions/integrations";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { StatusBadge } from "@/components/shared/StatusBadge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type {
  SerializedMarketplaceConnectionAccount,
  SerializedSyncHistoryJob,
} from "../types";

interface AmazonIntegrationClientProps {
  amazonConfigured: boolean;
  accounts: readonly SerializedMarketplaceConnectionAccount[];
  recentJobs: readonly SerializedSyncHistoryJob[];
  oauthStatus?: { connected: boolean; errorCode: string | null } | null;
}

function resolveAccountBadge(acct: SerializedMarketplaceConnectionAccount) {
  if (!acct.isActive || acct.status === "SUSPENDED") {
    return { status: "SUSPENDED", label: "Suspended", variant: "destructive" as const };
  }
  if (acct.status === "CONNECTED") {
    return { status: "CONNECTED", label: "Connected", variant: "success" as const };
  }
  if (acct.status === "ERROR") {
    return { status: "ERROR", label: "Reauthorization Needed", variant: "destructive" as const };
  }
  return { status: "DISCONNECTED", label: "Disconnected", variant: "default" as const };
}

function resolveJobBadge(status: SerializedSyncHistoryJob["status"]) {
  switch (status) {
    case "COMPLETED":
      return { status, label: "Completed", variant: "success" as const };
    case "RUNNING":
      return { status, label: "Running", variant: "info" as const };
    case "QUEUED":
      return { status, label: "Queued", variant: "warning" as const };
    case "FAILED":
      return { status, label: "Failed", variant: "destructive" as const };
    default:
      return { status, label: "Cancelled", variant: "default" as const };
  }
}

export default function AmazonIntegrationClient({
  amazonConfigured,
  accounts,
  recentJobs,
  oauthStatus,
}: AmazonIntegrationClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleOAuthConnect = (marketplaceAccountId?: string | null) => {
    setActionError(null);
    setBusyAction(`oauth:${marketplaceAccountId ?? "new"}`);
    startTransition(async () => {
      try {
        const res = await initiateAmazonOAuthAction({
          marketplaceAccountId: marketplaceAccountId ?? null,
        });
        if (!res.success || !res.data?.authorizationUrl) {
          const msg = res.error ?? "Amazon OAuth initiation failed.";
          setActionError(msg);
          toast.error(msg);
          return;
        }
        window.location.assign(res.data.authorizationUrl);
      } finally {
        setBusyAction(null);
      }
    });
  };

  const handleSyncOrders = (marketplaceAccountId: string) => {
    setActionError(null);
    setBusyAction(`sync:${marketplaceAccountId}`);
    startTransition(async () => {
      try {
        const res = await enqueueAmazonOrderSyncAction({ marketplaceAccountId });
        if (!res.success) {
          const msg = res.error ?? "Failed to queue Amazon order sync.";
          setActionError(msg);
          toast.error(msg);
          return;
        }
        toast.success(res.message ?? "Amazon order sync queued.");
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    });
  };

  const handleVerifyConnection = (marketplaceAccountId: string) => {
    setActionError(null);
    setBusyAction(`verify:${marketplaceAccountId}`);
    startTransition(async () => {
      try {
        const res = await verifyAmazonConnectionAction({ marketplaceAccountId });
        if (!res.success) {
          const msg = res.error ?? "Connection verification failed.";
          setActionError(msg);
          toast.error(msg);
          return;
        }
        toast.success(
          `Verified Amazon India SP-API access (${res.data?.marketplaceIds.join(", ") || "A21TJRUUN4KGV"}).`
        );
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    });
  };

  const handleToggleSync = (marketplaceAccountId: string, syncEnabled: boolean) => {
    setActionError(null);
    setBusyAction(`toggle:${marketplaceAccountId}`);
    startTransition(async () => {
      try {
        const res = await toggleMarketplaceSyncAction({
          marketplaceAccountId,
          syncEnabled,
        });
        if (!res.success) {
          toast.error(res.error ?? "Failed to update sync setting.");
          return;
        }
        toast.success(res.message ?? "Sync setting updated.");
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    });
  };

  const handleDisconnect = (marketplaceAccountId: string) => {
    setActionError(null);
    setBusyAction(`disconnect:${marketplaceAccountId}`);
    startTransition(async () => {
      try {
        const res = await disconnectMarketplaceAction({ marketplaceAccountId });
        if (!res.success) {
          toast.error(res.error ?? "Failed to disconnect Amazon account.");
          return;
        }
        toast.success(res.message ?? "Amazon account disconnected.");
        router.refresh();
      } finally {
        setBusyAction(null);
      }
    });
  };

  return (
    <AppShell>
      <ContentContainer className="space-y-6">
        <PageHeader
          title="Amazon India (SP-API)"
          description="Connect your Amazon Seller Central India account via LWA OAuth and synchronize non-PII orders (Orders API v2026-01-01)."
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" asChild>
                <Link href="/integrations/sync-history">
                  <History className="mr-2 h-4 w-4" />
                  Sync History
                </Link>
              </Button>
              <Button variant="outline" asChild>
                <Link href="/integrations">
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  All Integrations
                </Link>
              </Button>
            </div>
          }
        />

        {/* External Prerequisite & Availability Banner */}
        <div
          className={`rounded-lg border p-4 ${
            amazonConfigured
              ? "border-emerald-200 bg-emerald-50/60 text-emerald-950"
              : "border-amber-200 bg-amber-50/70 text-amber-950"
          }`}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              {amazonConfigured ? (
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
              ) : (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              )}
              <div className="space-y-1 text-sm">
                <p className="font-semibold">
                  {amazonConfigured
                    ? "Amazon SP-API OAuth Configured (India Marketplace: A21TJRUUN4KGV)"
                    : "Amazon SP-API Configuration Required"}
                </p>
                <p className="text-xs opacity-90">
                  {amazonConfigured
                    ? "Non-PII order synchronization uses Orders API v2026-01-01 (PROCEEDS, FULFILLMENT, PAYMENT) with a 30-day initial lookback. Buyer and recipient PII remain excluded. Public SP-API developer registration and seller authorization remain external prerequisites."
                    : "LWA client credentials and SP-API application ID are not configured in this environment. Public SP-API app registration, Amazon approval, and live seller authorization are required before connecting sellers."}
                </p>
              </div>
            </div>
            <Button
              onClick={() => handleOAuthConnect(null)}
              disabled={!amazonConfigured || isPending || busyAction !== null}
              className="shrink-0"
            >
              <ExternalLink className="mr-2 h-4 w-4" />
              {busyAction === "oauth:new" ? "Redirecting..." : "Connect Amazon Account"}
            </Button>
          </div>
        </div>

        {oauthStatus?.connected && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            <span>Amazon Seller Central authorization completed and encrypted credentials were saved.</span>
          </div>
        )}

        {oauthStatus?.errorCode && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
            <span>
              Amazon OAuth authorization did not complete ({oauthStatus.errorCode}). Please try connecting again.
            </span>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Connected Amazon Accounts */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Amazon Seller Connections
            </h2>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <Lock className="h-3.5 w-3.5" />
              Refresh tokens encrypted at rest (AES-256-GCM)
            </span>
          </div>

          {accounts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
              <p className="text-sm font-medium text-slate-800">
                No Amazon India seller account connected yet
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {amazonConfigured
                  ? "Use Connect Amazon Account above to authorize OMS through Amazon Seller Central."
                  : "Configure Amazon SP-API LWA credentials to enable seller OAuth onboarding."}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {accounts.map((acct) => {
                const badge = resolveAccountBadge(acct);
                const activeOrderSync = recentJobs.find(
                  (j) =>
                    j.marketplaceAccountId === acct.id &&
                    j.jobType === "ORDER_SYNC" &&
                    (j.status === "QUEUED" || j.status === "RUNNING")
                );
                const canSync =
                  amazonConfigured &&
                  acct.isActive &&
                  acct.status === "CONNECTED" &&
                  acct.syncEnabled &&
                  !activeOrderSync;

                return (
                  <div
                    key={acct.id}
                    className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs"
                  >
                    <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-slate-900">
                            {acct.displayName}
                          </h3>
                          <StatusBadge status={badge.status} label={badge.label} />
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                            Amazon India (A21TJRUUN4KGV)
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                          <span>
                            Seller ID:{" "}
                            <code className="font-mono text-slate-800">
                              {acct.externalSellerId ?? "Unassigned"}
                            </code>
                          </span>
                          <span>
                            Last Successful Sync:{" "}
                            {acct.lastSyncedAt
                              ? new Date(acct.lastSyncedAt).toLocaleString()
                              : "Never synced"}
                          </span>
                        </div>
                        {acct.lastError && (
                          <div className="mt-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                            <span className="font-semibold">Attention:</span> {acct.lastError}
                            {acct.lastError.toLowerCase().includes("re-auth") ||
                            acct.status === "ERROR" ? (
                              <span className="ml-1 font-medium">
                                Please click Reconnect via OAuth to restore authorization.
                              </span>
                            ) : null}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5">
                          <span className="text-xs font-medium text-slate-700">
                            Auto Sync
                          </span>
                          <Switch
                            checked={acct.syncEnabled}
                            disabled={
                              !acct.isActive ||
                              acct.status !== "CONNECTED" ||
                              isPending ||
                              busyAction !== null
                            }
                            onCheckedChange={(checked) => handleToggleSync(acct.id, checked)}
                            aria-label={`Toggle sync for ${acct.displayName}`}
                          />
                        </div>

                        <Button
                          size="sm"
                          onClick={() => handleSyncOrders(acct.id)}
                          disabled={!canSync || isPending || busyAction !== null}
                        >
                          <RefreshCw
                            className={`mr-1.5 h-3.5 w-3.5 ${
                              activeOrderSync || busyAction === `sync:${acct.id}`
                                ? "animate-spin"
                                : ""
                            }`}
                          />
                          {activeOrderSync
                            ? `Sync ${activeOrderSync.status === "RUNNING" ? "Running" : "Queued"}`
                            : busyAction === `sync:${acct.id}`
                            ? "Queueing..."
                            : "Sync Orders"}
                        </Button>

                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleVerifyConnection(acct.id)}
                          disabled={
                            !amazonConfigured ||
                            acct.status !== "CONNECTED" ||
                            isPending ||
                            busyAction !== null
                          }
                        >
                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                          {busyAction === `verify:${acct.id}` ? "Verifying..." : "Verify"}
                        </Button>

                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleOAuthConnect(acct.id)}
                          disabled={!amazonConfigured || isPending || busyAction !== null}
                        >
                          <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                          Reconnect
                        </Button>

                        {acct.status === "CONNECTED" && (
                          <AlertDialog>
                            <AlertDialogTrigger
                              disabled={isPending || busyAction !== null}
                              className="inline-flex h-8 items-center justify-center rounded-md bg-red-600 px-3 text-xs font-medium text-white hover:bg-red-700 disabled:pointer-events-none disabled:opacity-50"
                            >
                              <PowerOff className="mr-1.5 h-3.5 w-3.5" />
                              Disconnect
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>
                                  Disconnect {acct.displayName}?
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                  This revokes the active encrypted credential and cancels queued sync jobs. Historical orders remain preserved.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => handleDisconnect(acct.id)}
                                >
                                  Confirm Disconnect
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Recent Amazon Sync Jobs */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Recent Amazon Sync Jobs
            </h2>
            <Link
              href="/integrations/sync-history"
              className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline"
            >
              View full sync history →
            </Link>
          </div>

          {recentJobs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
              No Amazon synchronization jobs have been queued yet.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Job Type</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Attempts</th>
                    <th className="px-4 py-2.5 font-medium">Created</th>
                    <th className="px-4 py-2.5 font-medium">Completed</th>
                    <th className="px-4 py-2.5 font-medium">Diagnostics</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recentJobs.map((job) => {
                    const jobBadge = resolveJobBadge(job.status);
                    return (
                      <tr key={job.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono text-slate-800">
                          {job.jobType}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={jobBadge.status} label={jobBadge.label} />
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {job.attempts} / {job.maxAttempts}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {new Date(job.createdAt).toLocaleString()}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {job.completedAt
                            ? new Date(job.completedAt).toLocaleString()
                            : "—"}
                        </td>
                        <td className="max-w-xs truncate px-4 py-2.5 text-slate-600">
                          {job.lastError ? (
                            <span className="text-red-700" title={job.lastError}>
                              {job.lastError}
                            </span>
                          ) : job.status === "COMPLETED" && job.resultSummary ? (
                            <span className="font-mono text-emerald-800">
                              {job.resultSummary.ordersProcessed ?? 0} orders ·{" "}
                              {job.resultSummary.pagesFetched ?? 0}p/
                              {job.resultSummary.chunksCompleted ?? 0}c
                              {job.resultSummary.cancelledCount
                                ? ` · ${job.resultSummary.cancelledCount} cancelled`
                                : ""}
                            </span>
                          ) : job.status === "COMPLETED" ? (
                            <span className="text-emerald-700">Completed cleanly</span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </ContentContainer>
    </AppShell>
  );
}
