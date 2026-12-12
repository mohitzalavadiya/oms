"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Shield, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { governMarketplaceAccountAdminAction } from "@/actions/admin";
import type { SerializedAdminRedactedMarketplaceAccountSummary } from "@/lib/admin/serializers";

interface AdminMarketplacesClientProps {
  initialAccounts: SerializedAdminRedactedMarketplaceAccountSummary[];
}

const ACCOUNT_STATUS_OPTIONS = [
  "CONNECTED",
  "DISCONNECTED",
  "ERROR",
  "SUSPENDED",
] as const;

export default function AdminMarketplacesClient({
  initialAccounts,
}: AdminMarketplacesClientProps) {
  const router = useRouter();
  const [accounts, setAccounts] = useState(initialAccounts);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [editingAccount, setEditingAccount] =
    useState<SerializedAdminRedactedMarketplaceAccountSummary | null>(null);
  const [nextAccountStatus, setNextAccountStatus] = useState<string>("CONNECTED");
  const [nextIsActive, setNextIsActive] = useState<boolean>(true);
  const [nextSyncEnabled, setNextSyncEnabled] = useState<boolean>(true);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const filteredAccounts = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return accounts.filter((account) => {
      if (selectedStatus !== "all" && account.status !== selectedStatus) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        account.displayName.toLowerCase().includes(query) ||
        account.channel.toLowerCase().includes(query) ||
        account.workspaceId.toLowerCase().includes(query) ||
        account.externalSellerId.toLowerCase().includes(query)
      );
    });
  }, [accounts, searchQuery, selectedStatus]);

  function openGovernanceEditor(account: SerializedAdminRedactedMarketplaceAccountSummary) {
    setEditingAccount(account);
    setNextAccountStatus(account.status);
    setNextIsActive(account.isActive);
    setNextSyncEnabled(account.syncEnabled);
    setReason("");
    setFeedback(null);
  }

  async function handleSaveGovernance() {
    if (!editingAccount) return;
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
      const result = await governMarketplaceAccountAdminAction({
        marketplaceAccountId: editingAccount.id,
        nextAccountStatus: nextAccountStatus as (typeof ACCOUNT_STATUS_OPTIONS)[number],
        isActive: nextIsActive,
        syncEnabled: nextSyncEnabled,
        reason: trimmedReason,
      });

      if (!result.success || !result.data) {
        setFeedback({
          type: "error",
          text: result.error ?? "Failed to update marketplace account governance.",
        });
        return;
      }

      setAccounts((prev) =>
        prev.map((item) => (item.id === result.data!.id ? result.data! : item))
      );
      setEditingAccount(null);
      setReason("");
      setFeedback({
        type: "success",
        text: result.message ?? "Marketplace account governance updated.",
      });
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <ContentContainer>
      <PageHeader
        title="Marketplace Accounts & Governance"
        description="Inspect redacted marketplace connections across all tenant workspaces and govern account status, active state, and sync eligibility."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Marketplaces" },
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

        <SearchFilterBar
          searchPlaceholder="Search by display name, channel, workspace ID, or seller ID..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          statusOptions={ACCOUNT_STATUS_OPTIONS.map((status) => ({
            value: status,
            label: status,
          }))}
        />

        {editingAccount && (
          <Card className="border-amber-500/40">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                Govern Marketplace Account: {editingAccount.displayName} ({editingAccount.channel})
              </CardTitle>
              <CardDescription className="text-xs">
                Workspace: {editingAccount.workspaceId} · Audited via AuditLog
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block font-medium mb-1">Account Status</label>
                  <select
                    value={nextAccountStatus}
                    onChange={(e) => setNextAccountStatus(e.target.value)}
                    disabled={pending}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
                  >
                    {ACCOUNT_STATUS_OPTIONS.map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-2 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={nextIsActive}
                    onChange={(e) => setNextIsActive(e.target.checked)}
                    disabled={pending}
                  />
                  <span>Account Active (`isActive`)</span>
                </label>
                <label className="flex items-center gap-2 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={nextSyncEnabled}
                    onChange={(e) => setNextSyncEnabled(e.target.checked)}
                    disabled={pending}
                  />
                  <span>Sync Enabled (`syncEnabled`)</span>
                </label>
              </div>
              <div>
                <label
                  htmlFor="marketplace-governance-reason"
                  className="block font-medium mb-1"
                >
                  Governance Reason (required, 3–500 characters)
                </label>
                <input
                  id="marketplace-governance-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., Pause sync while seller refreshes expired OAuth token"
                  disabled={pending}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
                />
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={handleSaveGovernance} disabled={pending}>
                  {pending ? "Saving..." : "Confirm Governance Update"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingAccount(null)}
                  disabled={pending}
                >
                  Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {filteredAccounts.length === 0 ? (
          <Card className="p-8 text-center">
            <Shield className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
            <h3 className="text-sm font-semibold text-foreground">
              No marketplace accounts found
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              No tenant marketplace accounts match the current filter criteria.
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredAccounts.map((account) => (
              <Card key={account.id}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-sm">
                        {account.displayName} ({account.channel})
                      </CardTitle>
                      <CardDescription className="text-xs font-mono mt-0.5">
                        Workspace:{" "}
                        <Link
                          href={`/admin/businesses/${account.workspaceId}`}
                          className="text-primary hover:underline"
                        >
                          {account.workspaceId}
                        </Link>
                      </CardDescription>
                    </div>
                    <StatusBadge
                      status={account.status}
                      variant={
                        account.status === "CONNECTED"
                          ? "success"
                          : account.status === "ERROR" ||
                            account.status === "DISCONNECTED" ||
                            account.status === "SUSPENDED"
                          ? "destructive"
                          : "warning"
                      }
                    />
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
                    <div>
                      <span className="text-muted-foreground block">Seller ID</span>
                      <span className="font-mono text-foreground">{account.externalSellerId}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Flags</span>
                      <span className="font-mono text-foreground">
                        active={String(account.isActive)} · sync={String(account.syncEnabled)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Credential Versions</span>
                      <span className="font-mono text-foreground">
                        {account.credentials.length} redacted version(s)
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Refresh Lock</span>
                      <span className="font-mono text-foreground">
                        {account.tokenRefreshLocked ? "Locked" : "Unlocked"} (gen{" "}
                        {account.tokenRefreshGeneration})
                      </span>
                    </div>
                  </div>
                  {account.lastError && (
                    <div className="rounded-md bg-destructive/10 px-3 py-2 text-[11px] text-destructive font-mono break-all">
                      Last Error (Redacted): {account.lastError}
                    </div>
                  )}
                  <div className="pt-2 border-t border-border flex justify-end">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openGovernanceEditor(account)}
                    >
                      <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
                      Govern Account
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </ContentContainer>
  );
}
