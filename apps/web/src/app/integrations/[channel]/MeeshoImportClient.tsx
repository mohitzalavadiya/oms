"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { EmptyState } from "@/components/shared/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveMeeshoManualProfileAction } from "@/actions/meesho";
import type {
  MeeshoCommitResponseBody,
  MeeshoPreviewResponseBody,
  SerializedMeeshoManualProfile,
} from "@/lib/integrations/meesho-handlers";
import type {
  MeeshoColumnMapping,
  MeeshoDateFormatMode,
  MeeshoImportOptions,
  MeeshoLineKeyStrategy,
  OrderStatus,
} from "@oms/shared";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  Save,
  Upload,
} from "lucide-react";

interface MeeshoImportClientProps {
  profile: SerializedMeeshoManualProfile | null;
  defaultMapping: MeeshoColumnMapping;
  defaultOptions: MeeshoImportOptions;
}

function formatMapText(map?: Record<string, string>): string {
  if (!map || Object.keys(map).length === 0) return "";
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
}

function parsePaymentMethodMap(raw: string): Record<string, "PREPAID" | "COD"> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const result: Record<string, "PREPAID" | "COD"> = {};
  for (const part of trimmed.split(",")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    if (!k || !v) {
      throw new Error("Payment method map must use comma-separated key=PREPAID|COD pairs.");
    }
    const upper = v.toUpperCase();
    if (upper !== "PREPAID" && upper !== "COD") {
      throw new Error(`Invalid payment target "${v}" for "${k}". Use PREPAID or COD.`);
    }
    result[k] = upper;
  }
  return result;
}

const VALID_ORDER_STATUSES: readonly OrderStatus[] = [
  "PENDING",
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "RTO",
];

function parseStatusMap(raw: string): Record<string, OrderStatus> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const result: Record<string, OrderStatus> = {};
  for (const part of trimmed.split(",")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    if (!k || !v) {
      throw new Error("Status map must use comma-separated source=OMS_STATUS pairs.");
    }
    const upper = v.toUpperCase() as OrderStatus;
    if (!VALID_ORDER_STATUSES.includes(upper)) {
      throw new Error(`Unsupported OMS status "${v}" for "${k}".`);
    }
    result[k] = upper;
  }
  return result;
}

export default function MeeshoImportClient({
  profile,
  defaultMapping,
  defaultOptions,
}: MeeshoImportClientProps) {
  const router = useRouter();

  // Profile & mapping state
  const [displayName, setDisplayName] = useState(
    profile?.displayName ?? "Meesho Manual CSV Import"
  );
  const [mapping, setMapping] = useState<MeeshoColumnMapping>(
    profile?.mappingProfile ?? defaultMapping
  );
  const [lineKeyStrategy, setLineKeyStrategy] = useState<MeeshoLineKeyStrategy>(
    profile?.importOptions.lineKeyStrategy ?? defaultOptions.lineKeyStrategy
  );
  const [dateFormat, setDateFormat] = useState<MeeshoDateFormatMode>(
    profile?.importOptions.dateFormat ?? defaultOptions.dateFormat ?? "AUTO_IST"
  );
  const [paymentMapText, setPaymentMapText] = useState(
    formatMapText(profile?.importOptions.paymentMethodMap)
  );
  const [statusMapText, setStatusMapText] = useState(
    formatMapText(profile?.importOptions.statusMap)
  );
  const [profileBusy, setProfileBusy] = useState(false);

  // Upload, preview & commit state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [previewData, setPreviewData] = useState<MeeshoPreviewResponseBody | null>(
    null
  );
  const [commitData, setCommitData] = useState<MeeshoCommitResponseBody | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  function updateMappingField(
    key: keyof MeeshoColumnMapping,
    value: string
  ): void {
    setMapping((prev) => ({
      ...prev,
      [key]: value.trim() === "" ? null : value,
    }));
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setProfileBusy(true);
    try {
      const paymentMethodMap = parsePaymentMethodMap(paymentMapText);
      const statusMap = parseStatusMap(statusMapText);

      const res = await saveMeeshoManualProfileAction({
        displayName: displayName.trim(),
        ...(profile ? { expectedProfileVersion: profile.profileVersion } : {}),
        mappingProfile: {
          ...mapping,
          externalOrderId: mapping.externalOrderId.trim(),
          externalSku: mapping.externalSku.trim(),
          quantity: mapping.quantity.trim(),
          paymentMethod: mapping.paymentMethod.trim(),
          orderedAt: mapping.orderedAt.trim(),
        },
        importOptions: {
          lineKeyStrategy,
          dateFormat,
          ...(paymentMethodMap ? { paymentMethodMap } : {}),
          ...(statusMap ? { statusMap } : {}),
        },
      });

      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to save Meesho manual profile.",
        });
        return;
      }

      setPreviewData(null);
      setCommitData(null);
      setFeedback({
        type: "success",
        text: res.message ?? "Meesho manual import profile saved.",
      });
      router.refresh();
    } catch (err: unknown) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Invalid mapping configuration.",
      });
    } finally {
      setProfileBusy(false);
    }
  }

  async function handlePreviewSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedFile || previewBusy) return;
    setFeedback(null);
    setCommitData(null);
    setPreviewBusy(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await fetch("/api/integrations/meesho/import/preview", {
        method: "POST",
        body: formData,
      });
      const json = (await response.json()) as MeeshoPreviewResponseBody & {
        error?: string;
      };
      if (!response.ok) {
        setPreviewData(null);
        setFeedback({
          type: "error",
          text: json.error ?? "Failed to preview CSV file.",
        });
        return;
      }
      setPreviewData(json);
      setFeedback({
        type: json.summary.errorCount > 0 ? "error" : "success",
        text: `Preview ready: ${json.summary.validOrderCount} valid order(s), ${json.summary.errorCount} error(s) across ${json.summary.totalRows} row(s).`,
      });
    } catch {
      setFeedback({
        type: "error",
        text: "Network error while uploading CSV for preview.",
      });
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handleCommit() {
    if (!selectedFile || !previewData || commitBusy) return;
    setFeedback(null);
    setCommitBusy(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("previewToken", previewData.previewToken);
      formData.append("marketplaceAccountId", previewData.marketplaceAccountId);
      formData.append("profileVersion", String(previewData.profileVersion));

      const response = await fetch("/api/integrations/meesho/import/commit", {
        method: "POST",
        body: formData,
      });
      const json = (await response.json()) as MeeshoCommitResponseBody & {
        error?: string;
      };
      if (!response.ok) {
        setFeedback({
          type: "error",
          text: json.error ?? "Failed to commit Meesho CSV import.",
        });
        return;
      }

      setCommitData(json);
      if (json.allEligibleOrdersReplayed) {
        setFeedback({
          type: "success",
          text: `Safe idempotent replay: all ${json.idempotentCount} eligible order(s) were already imported.`,
        });
      } else {
        setFeedback({
          type: json.hasNonReplayOutcomes ? "error" : "success",
          text: `Commit complete: ${json.createdCount} created, ${json.idempotentCount} replayed, ${json.conflictCount} conflict(s), ${json.errorCount} error(s).`,
        });
      }
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        text: "Network error while committing CSV import.",
      });
    } finally {
      setCommitBusy(false);
    }
  }

  function downloadErrorCsv(csvText: string) {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "meesho-import-errors.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const requiredFields: Array<{ key: keyof MeeshoColumnMapping; label: string }> = [
    { key: "externalOrderId", label: "External Order ID *" },
    { key: "externalSku", label: "External SKU *" },
    { key: "quantity", label: "Quantity *" },
    { key: "paymentMethod", label: "Payment Method *" },
    { key: "orderedAt", label: "Ordered At *" },
  ];

  const optionalFields: Array<{ key: keyof MeeshoColumnMapping; label: string }> = [
    { key: "externalLineKey", label: "External Line Key" },
    { key: "unitPrice", label: "Unit Price (INR)" },
    { key: "lineTotal", label: "Line Total (INR)" },
    { key: "title", label: "Product Title" },
    { key: "orderStatus", label: "Marketplace Status" },
    { key: "subtotalAmount", label: "Order Subtotal" },
    { key: "discountAmount", label: "Order Discount" },
    { key: "taxAmount", label: "Order Tax" },
    { key: "shippingAmount", label: "Order Shipping" },
    { key: "totalAmount", label: "Order Total" },
    { key: "codCollectedAmount", label: "COD Collected" },
    { key: "customerName", label: "Customer Name" },
    { key: "shippingAddress", label: "Shipping Address" },
    { key: "shippingCity", label: "Shipping City" },
    { key: "shippingState", label: "Shipping State" },
    { key: "shippingPincode", label: "Shipping Pincode" },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Meesho — Manual CSV Import"
          description="Configure CSV column mappings, preview grouped orders, and commit eligible orders into your workspace."
          actions={
            <div className="flex items-center gap-2">
              <Badge
                variant="outline"
                className="border-amber-200 bg-amber-50 text-amber-800"
              >
                {profile?.isActive
                  ? "Manual File Import Ready (API Unavailable)"
                  : "Manual File Import (Setup Required)"}
              </Badge>
              <Button variant="outline" size="sm" asChild>
                <Link href="/integrations">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  All Integrations
                </Link>
              </Button>
            </div>
          }
        />

        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
          <div>
            <p className="font-semibold text-slate-900">
              Manual CSV Import Only (Meesho API Unavailable)
            </p>
            <p className="mt-0.5">
              Meesho direct OAuth/API sync and automated worker jobs remain disabled. Imports create
              workspace <span className="font-mono">Order</span> and{" "}
              <span className="font-mono">OrderItem</span> records only without auto-reserving
              inventory. Limits: UTF-8 CSV up to 5 MB and 5,000 data rows (XLSX requires separate approval).
            </p>
          </div>
        </div>

        {feedback && (
          <div
            className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
              feedback.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-red-200 bg-red-50 text-red-700"
            }`}
          >
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* 1. Profile & Column Mapping */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">
                1. Manual Import Profile & Column Mapping
              </CardTitle>
              {profile && (
                <span className="font-mono text-xs text-slate-500">
                  Profile v{profile.profileVersion} · Status: {profile.status} · Mode:{" "}
                  {profile.importMode}
                </span>
              )}
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveProfile} className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="displayName">Profile Name</Label>
                  <Input
                    id="displayName"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="lineKeyStrategy">Line Key Strategy</Label>
                  <select
                    id="lineKeyStrategy"
                    value={lineKeyStrategy}
                    onChange={(e) =>
                      setLineKeyStrategy(e.target.value as MeeshoLineKeyStrategy)
                    }
                    className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 py-1 text-sm"
                  >
                    <option value="EXTERNAL_SKU_UNIQUE">
                      EXTERNAL_SKU_UNIQUE (derive from SKU when unique per order)
                    </option>
                    <option value="EXPLICIT_COLUMN">
                      EXPLICIT_COLUMN (require mapped externalLineKey column)
                    </option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="dateFormat">Date Interpretation (IST)</Label>
                  <select
                    id="dateFormat"
                    value={dateFormat}
                    onChange={(e) =>
                      setDateFormat(e.target.value as MeeshoDateFormatMode)
                    }
                    className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 py-1 text-sm"
                  >
                    <option value="AUTO_IST">AUTO_IST (DD/MM/YYYY + ISO)</option>
                    <option value="DD_MM_YYYY_IST">DD_MM_YYYY_IST strict</option>
                    <option value="ISO_8601">ISO_8601</option>
                  </select>
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Required CSV Column Headers
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {requiredFields.map(({ key, label }) => (
                    <div key={key} className="space-y-1">
                      <Label htmlFor={`map-${key}`} className="text-xs">
                        {label}
                      </Label>
                      <Input
                        id={`map-${key}`}
                        required
                        value={mapping[key] ?? ""}
                        onChange={(e) =>
                          setMapping((prev) => ({
                            ...prev,
                            [key]: e.target.value,
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Pricing & Optional CSV Column Headers (map Unit Price and/or Line Total)
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {optionalFields.map(({ key, label }) => (
                    <div key={key} className="space-y-1">
                      <Label htmlFor={`map-${key}`} className="text-xs">
                        {label}
                      </Label>
                      <Input
                        id={`map-${key}`}
                        value={mapping[key] ?? ""}
                        onChange={(e) => updateMappingField(key, e.target.value)}
                        placeholder="Optional CSV header"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="paymentMap" className="text-xs">
                    Payment Method Mapping (comma-separated: e.g. Cash on Delivery=COD, Online=PREPAID)
                  </Label>
                  <Input
                    id="paymentMap"
                    value={paymentMapText}
                    onChange={(e) => setPaymentMapText(e.target.value)}
                    placeholder="Optional custom payment strings"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="statusMap" className="text-xs">
                    Marketplace Status Mapping (comma-separated: e.g. Ready to Ship=PACKED, Delivered=DELIVERED)
                  </Label>
                  <Input
                    id="statusMap"
                    value={statusMapText}
                    onChange={(e) => setStatusMapText(e.target.value)}
                    placeholder="Required if CSV contains non-standard status strings"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <Button type="submit" disabled={profileBusy}>
                  <Save className="mr-1.5 h-4 w-4" />
                  {profileBusy
                    ? "Saving Profile..."
                    : profile
                      ? "Save Mapping Profile"
                      : "Initialize Manual Import Profile"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* 2. Upload & Preview */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              2. Upload & Preview CSV (Max 5 MB · Max 5,000 Rows)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {!profile ? (
              <EmptyState
                icon={FileSpreadsheet}
                title="Save your manual import profile first"
                description="Initialize and save your Meesho CSV mapping profile above before uploading a CSV file."
              />
            ) : (
              <form
                onSubmit={handlePreviewSubmit}
                className="flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="flex-1 space-y-1">
                  <Label htmlFor="csvFile">Meesho Orders CSV File</Label>
                  <Input
                    id="csvFile"
                    type="file"
                    accept=".csv,text/csv"
                    onChange={(e) => {
                      const file = e.target.files?.[0] ?? null;
                      setSelectedFile(file);
                      setPreviewData(null);
                      setCommitData(null);
                    }}
                  />
                </div>
                <Button
                  type="submit"
                  disabled={!selectedFile || previewBusy}
                >
                  <Upload className="mr-1.5 h-4 w-4" />
                  {previewBusy ? "Previewing..." : "Upload & Preview"}
                </Button>
              </form>
            )}

            {previewData && (
              <div className="space-y-4 border-t border-slate-200 pt-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs text-slate-500">Data Rows</p>
                    <p className="text-lg font-semibold">{previewData.summary.totalRows}</p>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                    <p className="text-xs text-emerald-700">Valid Orders</p>
                    <p className="text-lg font-semibold text-emerald-900">
                      {previewData.summary.validOrderCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3">
                    <p className="text-xs text-red-700">Validation Errors</p>
                    <p className="text-lg font-semibold text-red-900">
                      {previewData.summary.errorCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs text-slate-500">Deduplicated Rows</p>
                    <p className="text-lg font-semibold">
                      {previewData.summary.deduplicatedRowCount}
                    </p>
                  </div>
                </div>

                {previewData.errors.length > 0 && (
                  <div className="space-y-2 rounded-lg border border-red-200 bg-red-50/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-red-900">
                        Row & Order Validation Errors ({previewData.errors.length})
                      </p>
                      {previewData.errorCsv && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => downloadErrorCsv(previewData.errorCsv!)}
                        >
                          <Download className="mr-1.5 h-3.5 w-3.5" />
                          Download Formula-Safe Error CSV
                        </Button>
                      )}
                    </div>
                    <div className="max-h-52 overflow-y-auto text-xs text-red-800">
                      {previewData.errors.slice(0, 50).map((err, idx) => (
                        <p key={`${err.rowNumber}-${idx}`} className="py-1">
                          Row {err.rowNumber}
                          {err.externalOrderId ? ` (${err.externalOrderId})` : ""}: [
                          {err.code}] {err.message}
                        </p>
                      ))}
                    </div>
                  </div>
                )}

                {previewData.validOrders.length > 0 && (
                  <div className="space-y-3">
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                          <tr>
                            <th className="px-3 py-2">External Order ID</th>
                            <th className="px-3 py-2">Items</th>
                            <th className="px-3 py-2">Payment</th>
                            <th className="px-3 py-2">Total (INR)</th>
                            <th className="px-3 py-2">Ordered At</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {previewData.validOrders.slice(0, 50).map((ord) => (
                            <tr key={ord.externalOrderId}>
                              <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                                {ord.externalOrderId}
                              </td>
                              <td className="px-3 py-2 text-slate-700">
                                {ord.items.length} line(s)
                              </td>
                              <td className="px-3 py-2 text-slate-700">
                                {ord.paymentMethod}
                              </td>
                              <td className="px-3 py-2 font-medium text-slate-900">
                                ₹{ord.totalAmount}
                              </td>
                              <td className="px-3 py-2 text-slate-500">
                                {new Date(ord.orderedAt).toLocaleString("en-IN", {
                                  timeZone: "Asia/Kolkata",
                                })}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <p className="font-mono text-xs text-slate-500">
                        SHA-256: {previewData.fileSha256.slice(0, 16)}… · Profile v
                        {previewData.profileVersion}
                      </p>
                      <Button
                        type="button"
                        onClick={handleCommit}
                        disabled={commitBusy || previewData.validOrders.length === 0}
                      >
                        <CheckCircle2 className="mr-1.5 h-4 w-4" />
                        {commitBusy
                          ? "Committing Orders..."
                          : `Confirm & Commit ${previewData.validOrders.length} Valid Order(s)`}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* 3. Commit Results */}
        {commitData && (
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">3. Per-Order Commit Outcomes</CardTitle>
                <Button variant="outline" size="sm" asChild>
                  <Link href="/orders">View Workspace Orders</Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-slate-600">
                Created: <strong>{commitData.createdCount}</strong> · Replayed:{" "}
                <strong>{commitData.idempotentCount}</strong> · Conflicts:{" "}
                <strong>{commitData.conflictCount}</strong> · Errors:{" "}
                <strong>{commitData.errorCount}</strong>
              </p>
              <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">External Order ID</th>
                      <th className="px-3 py-2">Outcome</th>
                      <th className="px-3 py-2">Items</th>
                      <th className="px-3 py-2">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {commitData.outcomes.map((o) => (
                      <tr key={o.externalOrderId}>
                        <td className="px-3 py-2 font-mono font-semibold">
                          {o.externalOrderId}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant="outline">{o.status}</Badge>
                        </td>
                        <td className="px-3 py-2">{o.itemCount}</td>
                        <td className="px-3 py-2 text-slate-600">{o.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        )}
      </ContentContainer>
    </AppShell>
  );
}
