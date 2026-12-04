"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormik } from "formik";
import { toast } from "sonner";
import {
  ArrowLeft,
  ShieldCheck,
  Lock,
  ExternalLink,
  AlertTriangle,
  PowerOff,
  CheckCircle2,
} from "lucide-react";
import { connectMarketplaceAccountSchema } from "@oms/shared";
import {
  connectMarketplaceAction,
  disconnectMarketplaceAction,
  toggleMarketplaceSyncAction,
} from "@/actions/integrations";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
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
import type { ChannelCapabilityItem, SerializedMarketplaceConnectionAccount } from "../types";

interface ChannelDetailClientProps {
  channelKey: "amazon" | "flipkart" | "meesho";
  capability: ChannelCapabilityItem;
  accounts: readonly SerializedMarketplaceConnectionAccount[];
}

const CHANNEL_PORTAL_META: Record<
  "amazon" | "flipkart" | "meesho",
  {
    title: string;
    portalUrl: string;
    portalName: string;
    instructions: readonly string[];
    secretFields: readonly { id: string; label: string; placeholder: string; isSecret?: boolean }[];
  }
> = {
  amazon: {
    title: "Amazon India (SP-API)",
    portalUrl: "https://sellercentral.amazon.in",
    portalName: "Amazon Seller Central India",
    instructions: [
      "Amazon India SP-API onboarding mode (SaaS OAuth vs. private app) is pending Stage 2–4 verification.",
      "Once enabled, credentials will be validated server-side outside database transactions.",
      "Submitted secrets are write-only and encrypted with AES-256-GCM; they are never returned to the browser.",
    ],
    secretFields: [
      { id: "displayName", label: "Account Display Name", placeholder: "e.g. Amazon India Primary" },
      { id: "externalSellerId", label: "Merchant / Seller ID", placeholder: "e.g. A2XXXXXXXXXXXX" },
      { id: "clientSecret", label: "LWA Client Secret (Write-Only)", placeholder: "••••••••••••••••", isSecret: true },
      { id: "refreshToken", label: "SP-API Refresh Token (Write-Only)", placeholder: "••••••••••••••••", isSecret: true },
    ],
  },
  flipkart: {
    title: "Flipkart Marketplace",
    portalUrl: "https://seller.flipkart.com",
    portalName: "Flipkart Seller Hub",
    instructions: [
      "Flipkart Seller API token endpoint and permission mode are pending Stage 2–4 verification.",
      "Once enabled, credentials will be validated server-side outside database transactions.",
      "Submitted secrets are write-only and encrypted with AES-256-GCM; they are never returned to the browser.",
    ],
    secretFields: [
      { id: "displayName", label: "Account Display Name", placeholder: "e.g. Flipkart Primary" },
      { id: "externalSellerId", label: "Flipkart Seller Location ID", placeholder: "e.g. loc_xxxxxxxxx" },
      { id: "appSecret", label: "Application Secret (Write-Only)", placeholder: "••••••••••••••••", isSecret: true },
    ],
  },
  meesho: {
    title: "Meesho Supplier Hub",
    portalUrl: "https://supplier.meesho.com",
    portalName: "Meesho Supplier Panel",
    instructions: [
      "Meesho direct developer API and webhook integration is unavailable in this release.",
      "Manual CSV/XLSX order and inventory import workflows are planned for Phase 3.4.",
    ],
    secretFields: [],
  },
};

function resolveAccountBadge(acct: SerializedMarketplaceConnectionAccount) {
  if (!acct.isActive || acct.status === "SUSPENDED") {
    return { status: "SUSPENDED", label: "Suspended", variant: "destructive" as const };
  }
  if (acct.status === "CONNECTED") {
    return { status: "CONNECTED", label: "Connected", variant: "success" as const };
  }
  if (acct.status === "ERROR") {
    return { status: "ERROR", label: "Error", variant: "destructive" as const };
  }
  return { status: "DISCONNECTED", label: "Disconnected", variant: "default" as const };
}

export default function ChannelDetailClient({
  channelKey,
  capability,
  accounts,
}: ChannelDetailClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const meta = CHANNEL_PORTAL_META[channelKey];

  const formik = useFormik({
    initialValues: {
      displayName: "",
      externalSellerId: "",
      externalShopId: "",
    },
    validationSchema: connectMarketplaceAccountSchema.pick([
      "displayName",
      "externalSellerId",
      "externalShopId",
    ]),
    onSubmit: async (values) => {
      const result = await connectMarketplaceAction({
        channel: capability.channel,
        ...(values.displayName.trim() ? { displayName: values.displayName.trim() } : {}),
        ...(values.externalSellerId.trim() ? { externalSellerId: values.externalSellerId.trim() } : {}),
        ...(values.externalShopId.trim() ? { externalShopId: values.externalShopId.trim() } : {}),
      });

      if (!result.success) {
        toast.error(result.error ?? "Marketplace connection is unavailable.");
        return;
      }
      toast.success(result.message ?? "Marketplace account connected.");
      router.refresh();
    },
  });

  function handleSyncToggle(marketplaceAccountId: string, nextSyncEnabled: boolean) {
    setBusyAccountId(marketplaceAccountId);
    startTransition(async () => {
      try {
        const res = await toggleMarketplaceSyncAction({
          marketplaceAccountId,
          syncEnabled: nextSyncEnabled,
        });
        if (!res.success) {
          toast.error(res.error ?? "Failed to update sync setting.");
          return;
        }
        toast.success(res.message ?? "Synchronization setting updated.");
        router.refresh();
      } finally {
        setBusyAccountId(null);
      }
    });
  }

  function handleDisconnect(marketplaceAccountId: string) {
    setBusyAccountId(marketplaceAccountId);
    startTransition(async () => {
      try {
        const res = await disconnectMarketplaceAction({
          marketplaceAccountId,
          reason: "Disconnected by business owner via Integrations UI",
        });
        if (!res.success) {
          toast.error(res.error ?? "Failed to disconnect marketplace account.");
          return;
        }
        toast.success(res.message ?? "Marketplace account disconnected.");
        router.refresh();
      } finally {
        setBusyAccountId(null);
      }
    });
  }

  if (channelKey === "meesho") {
    return (
      <AppShell>
        <ContentContainer>
          <PageHeader
            title={`${meta.title} Connection`}
            description="Meesho direct API integration is unavailable in this release."
            breadcrumbs={[
              { label: "Dashboard", href: "/" },
              { label: "Integrations", href: "/integrations" },
              { label: meta.title },
            ]}
            actions={
              <Button variant="outline" size="sm" asChild>
                <Link href="/integrations">
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Back to Integrations
                </Link>
              </Button>
            }
          />

          <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-2xl">
            <div className="flex items-start gap-4">
              <div className="h-12 w-12 rounded-xl bg-pink-600 flex items-center justify-center text-white font-bold text-lg shrink-0">
                M
              </div>
              <div className="space-y-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-lg font-semibold text-slate-900">{meta.title}</h2>
                  <StatusBadge status="ARCHIVED" label="Unavailable" variant="default" />
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Direct Meesho third-party API and webhook synchronization is unavailable. No automated credential onboarding or background sync is active for Meesho.
                </p>
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 text-xs text-slate-600 space-y-1.5">
                  <p className="font-semibold text-slate-800">Planned Future Support</p>
                  <p>
                    Manual CSV/XLSX order and inventory import workflows for Meesho are scheduled for Phase 3.4.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </ContentContainer>
      </AppShell>
    );
  }

  const primaryBadge =
    accounts.length > 0
      ? resolveAccountBadge(accounts[0]!)
      : {
          status: "PENDING",
          label: capability.connectionEnabled ? "Not Connected" : "Awaiting API Verification",
          variant: "warning" as const,
        };

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`${meta.title} Connection`}
          description="Inspect workspace marketplace accounts, govern sync toggles, and view verification status."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Integrations", href: "/integrations" },
            { label: meta.title },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/integrations">
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Back to Integrations
                </Link>
              </Button>
              <Button size="sm" variant="outline" asChild>
                <a href={meta.portalUrl} target="_blank" rel="noopener noreferrer">
                  Open {meta.portalName}
                  <ExternalLink className="ml-2 h-3.5 w-3.5" />
                </a>
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Channel status banner */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600 font-bold text-lg">
                {capability.displayName[0]}
              </div>
              <div>
                <div className="flex items-center gap-2.5">
                  <h3 className="font-semibold text-slate-900 text-lg">{meta.title}</h3>
                  <StatusBadge
                    status={primaryBadge.status}
                    label={primaryBadge.label}
                    variant={primaryBadge.variant}
                  />
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {capability.connectionEnabled
                    ? "Authentication contract verified"
                    : "Seller connection establishment is disabled pending official authentication contract verification (D11)."}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              {/* Workspace accounts list (if any exist) */}
              {accounts.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h3 className="font-semibold text-slate-900 text-base">
                    Workspace Accounts ({accounts.length})
                  </h3>
                  <div className="space-y-4">
                    {accounts.map((acct) => {
                      const badge = resolveAccountBadge(acct);
                      const latestCred = acct.credentials[0] ?? null;
                      const isRowBusy = isPending && busyAccountId === acct.id;
                      const canToggleSync = acct.isActive && acct.status === "CONNECTED";

                      return (
                        <div
                          key={acct.id}
                          className="rounded-xl border border-slate-200/80 p-4 space-y-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-slate-900 text-sm">
                                  {acct.displayName}
                                </span>
                                <StatusBadge
                                  status={badge.status}
                                  label={badge.label}
                                  variant={badge.variant}
                                />
                              </div>
                              <p className="text-xs text-slate-500 mt-1 font-mono">
                                Seller ID: {acct.externalSellerId}
                              </p>
                            </div>

                            <div className="flex items-center gap-4">
                              <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                                <span>Sync Enabled</span>
                                <Switch
                                  checked={acct.syncEnabled}
                                  disabled={!canToggleSync || isRowBusy}
                                  onCheckedChange={(checked) =>
                                    handleSyncToggle(acct.id, Boolean(checked))
                                  }
                                />
                              </label>

                              {acct.status !== "DISCONNECTED" && (
                                <AlertDialog>
                                  <AlertDialogTrigger
                                    render={
                                      <Button
                                        size="sm"
                                        variant="destructive"
                                        disabled={isRowBusy}
                                      >
                                        <PowerOff className="mr-1.5 h-3.5 w-3.5" />
                                        Disconnect
                                      </Button>
                                    }
                                  />
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>
                                        Disconnect {acct.displayName}?
                                      </AlertDialogTitle>
                                      <AlertDialogDescription>
                                        This will mark the account as disconnected, pause synchronization, revoke all active credentials, and cancel queued sync jobs.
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

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-100 text-xs">
                            <div>
                              <span className="text-slate-400 block">Credential Version</span>
                              <span className="font-medium text-slate-800">
                                {latestCred ? `v${latestCred.version} (${latestCred.keyVersion})` : "None"}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Credential State</span>
                              <span className="font-medium text-slate-800">
                                {latestCred
                                  ? latestCred.isActive
                                    ? "Active"
                                    : "Revoked / Rotated"
                                  : "—"}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Token Expires</span>
                              <span className="font-medium text-slate-800">
                                {latestCred?.expiresAt
                                  ? new Date(latestCred.expiresAt).toLocaleString()
                                  : "—"}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Last Synced</span>
                              <span className="font-medium text-slate-800">
                                {acct.lastSyncedAt
                                  ? new Date(acct.lastSyncedAt).toLocaleString()
                                  : "Never"}
                              </span>
                            </div>
                          </div>

                          {acct.lastError && (
                            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 flex items-start gap-2">
                              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                              <span>{acct.lastError}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Connect / Reconnect form (strictly disabled until D11 Stages 2-4 verified) */}
              <form
                onSubmit={formik.handleSubmit}
                className="bg-white border border-slate-200 rounded-xl p-6"
              >
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <Lock className="h-5 w-5 text-blue-600" />
                    <h3 className="font-semibold text-slate-900 text-base">
                      Connect / Reconnect Account
                    </h3>
                  </div>
                  {!capability.connectionEnabled && (
                    <StatusBadge
                      status="PENDING"
                      label="Disabled Pending Verification"
                      variant="warning"
                    />
                  )}
                </div>

                <p className="text-xs text-slate-500 mb-5">
                  {capability.connectionEnabled
                    ? "Enter seller credentials below. Values are write-only and encrypted at rest using AES-256-GCM."
                    : `${capability.displayName} connection establishment is disabled until official authentication contracts and developer credentials are verified (D11).`}
                </p>

                <div className="space-y-4">
                  {meta.secretFields.map((field) => (
                    <div key={field.id} className="space-y-1.5">
                      <label
                        htmlFor={`field-${field.id}`}
                        className="text-xs font-semibold text-slate-700"
                      >
                        {field.label}
                      </label>
                      <input
                        id={`field-${field.id}`}
                        name={field.id}
                        type={field.isSecret ? "password" : "text"}
                        disabled={!capability.connectionEnabled || formik.isSubmitting}
                        placeholder={field.placeholder}
                        autoComplete="off"
                        value={
                          field.isSecret
                            ? ""
                            : (formik.values[field.id as keyof typeof formik.values] ?? "")
                        }
                        onChange={field.isSecret ? undefined : formik.handleChange}
                        className="w-full h-10 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-600 placeholder:text-slate-400 disabled:cursor-not-allowed focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-500">
                    Never prefilled from the database · Encrypted via AES-256-GCM
                  </span>
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={!capability.connectionEnabled || formik.isSubmitting}
                  >
                    {capability.connectionEnabled
                      ? "Validate & Connect Account"
                      : "Awaiting API Verification"}
                  </Button>
                </div>
              </form>
            </div>

            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h4 className="text-sm font-semibold text-slate-900 mb-3">
                  Verification &amp; Security Notes
                </h4>
                <div className="space-y-3">
                  {meta.instructions.map((step, idx) => (
                    <div key={idx} className="flex items-start gap-2.5 text-xs text-slate-600">
                      <CheckCircle2 className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{step}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-blue-50/50 border border-blue-200 rounded-xl p-5">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">
                      Strict Tenant &amp; Vault Isolation
                    </h4>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      All connection actions derive workspace identity strictly from your authenticated session and fail closed when a channel contract is unverified.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
