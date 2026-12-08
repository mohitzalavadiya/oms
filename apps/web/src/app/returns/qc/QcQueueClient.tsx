"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ClipboardCheck } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { recordReturnInspectionAction } from "@/actions/returns";
import { formatIstDateTime, toBadgeStatus } from "@/lib/returns/serializers";

export interface AwaitingQcRow {
  returnItemId: string;
  returnRequestId: string;
  returnNumber: string;
  returnType: string;
  orderId: string;
  externalOrderId: string;
  channel: string;
  externalSku: string;
  title: string;
  productVariantId: string | null;
  receivedQty: number;
  inspectedQty: number;
  remainingQty: number;
}

export interface QcInspectionRow {
  id: string;
  disposition: string;
  status: string;
  rejectedCustodyStatus: string | null;
  inspectedQty: number;
  inspectedAt: string | null;
  returnRequestId: string;
  returnNumber: string;
  returnType: string;
  internalSku: string;
  title: string;
  evidenceCount: number;
}

interface QcQueueClientProps {
  awaitingQc: AwaitingQcRow[];
  inspections: QcInspectionRow[];
  totalInspections: number;
  page: number;
  pageSize: number;
  initialFilters: {
    search: string;
    disposition: string;
    status: string;
  };
}

const DISPOSITIONS = [
  { value: "RESTOCK", label: "RESTOCK — Return to sellable ON_HAND stock" },
  { value: "DAMAGED", label: "DAMAGED — Move to DAMAGED hold" },
  { value: "REPAIR", label: "REPAIR — Move to DAMAGED hold for repair" },
  { value: "QUARANTINE", label: "QUARANTINE — Move to DAMAGED hold for inspection" },
  { value: "SCRAP", label: "SCRAP — Permanent write-off (requires confirmation)" },
  { value: "CLAIM_REJECTED", label: "CLAIM_REJECTED — Hold in rejected custody (no stock)" },
] as const;

export function QcQueueClient({
  awaitingQc,
  inspections,
  totalInspections,
  page,
  pageSize,
  initialFilters,
}: QcQueueClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [searchValue, setSearchValue] = useState(initialFilters.search);
  const [dispositionFilter, setDispositionFilter] = useState(initialFilters.disposition);
  const [statusFilter, setStatusFilter] = useState(initialFilters.status);

  const [inspectTarget, setInspectTarget] = useState<AwaitingQcRow | null>(null);
  const [disposition, setDisposition] = useState<string>("RESTOCK");
  const [inspectedQty, setInspectedQty] = useState<number>(1);
  const [notes, setNotes] = useState("");
  const [confirmHighImpact, setConfirmHighImpact] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function pushFilters(next: {
    search?: string;
    disposition?: string;
    status?: string;
    page?: number;
  }) {
    const qs = new URLSearchParams();
    const s = next.search !== undefined ? next.search : searchValue;
    const d = next.disposition !== undefined ? next.disposition : dispositionFilter;
    const st = next.status !== undefined ? next.status : statusFilter;
    const p = next.page ?? 1;
    if (s.trim()) qs.set("search", s.trim());
    if (d && d !== "ALL") qs.set("disposition", d);
    if (st && st !== "ALL") qs.set("status", st);
    if (p > 1) qs.set("page", String(p));
    const q = qs.toString();
    router.push(q ? `/returns/qc?${q}` : "/returns/qc");
  }

  function openInspectModal(row: AwaitingQcRow) {
    setFormError(null);
    setInspectTarget(row);
    setDisposition("RESTOCK");
    setInspectedQty(row.remainingQty);
    setNotes("");
    setConfirmHighImpact(false);
  }

  function handleRecordInspection() {
    if (!inspectTarget) return;
    setFormError(null);
    if (inspectedQty <= 0 || inspectedQty > inspectTarget.remainingQty) {
      setFormError(`Inspected quantity must be between 1 and ${inspectTarget.remainingQty}.`);
      return;
    }
    if ((disposition === "SCRAP" || disposition === "CLAIM_REJECTED") && !confirmHighImpact) {
      setFormError("Please confirm this consequential QC disposition before submitting.");
      return;
    }

    startTransition(async () => {
      const res = await recordReturnInspectionAction({
        returnItemId: inspectTarget.returnItemId,
        disposition: disposition as never,
        inspectedQty,
        rejectedCustodyStatus:
          disposition === "CLAIM_REJECTED" ? "HELD_REJECTED_CUSTODY" : null,
        notes: notes.trim() || null,
        idempotencyKey: `ui-qc-${inspectTarget.returnItemId}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setFormError(res.error);
        return;
      }
      setInspectTarget(null);
      router.push(`/returns/qc/${res.data.inspectionId}`);
      router.refresh();
    });
  }

  const awaitingColumns: DataTableColumn<AwaitingQcRow>[] = [
    {
      id: "returnNumber",
      header: "Return",
      cell: (row) => (
        <div className="space-y-0.5">
          <Link
            href={`/returns/${row.returnRequestId}`}
            className="font-semibold text-primary hover:underline"
          >
            {row.returnNumber}
          </Link>
          <div className="text-xs text-muted-foreground">
            {row.returnType} · {row.externalOrderId} ({row.channel})
          </div>
        </div>
      ),
    },
    {
      id: "sku",
      header: "Item",
      cell: (row) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.title}</div>
          <div className="text-xs text-muted-foreground">
            SKU: {row.externalSku}
            {!row.productVariantId && (
              <span className="ml-1.5 text-destructive">(Unmapped SKU)</span>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "qty",
      header: "Awaiting QC",
      cell: (row) => (
        <div className="text-sm tabular-nums">
          <span className="font-semibold text-amber-600 dark:text-amber-400">
            {row.remainingQty}
          </span>
          <span className="text-xs text-muted-foreground">
            {" "}
            / {row.receivedQty} received ({row.inspectedQty} inspected)
          </span>
        </div>
      ),
    },
    {
      id: "action",
      header: "",
      cell: (row) => (
        <Button size="sm" onClick={() => openInspectModal(row)}>
          <ClipboardCheck className="mr-1.5 h-3.5 w-3.5" />
          Inspect
        </Button>
      ),
    },
  ];

  const historyColumns: DataTableColumn<QcInspectionRow>[] = [
    {
      id: "id",
      header: "Inspection",
      cell: (row) => (
        <div className="space-y-0.5">
          <Link
            href={`/returns/qc/${row.id}`}
            className="font-mono text-xs font-semibold text-primary hover:underline"
          >
            {row.id}
          </Link>
          <div className="text-xs text-muted-foreground">
            Return:{" "}
            <Link href={`/returns/${row.returnRequestId}`} className="hover:underline">
              {row.returnNumber}
            </Link>
          </div>
        </div>
      ),
    },
    {
      id: "sku",
      header: "Product",
      cell: (row) => (
        <div className="space-y-0.5">
          <div className="font-medium text-sm">{row.title}</div>
          <div className="text-xs text-muted-foreground">SKU: {row.internalSku}</div>
        </div>
      ),
    },
    {
      id: "disposition",
      header: "Disposition",
      cell: (row) => (
        <div className="space-y-1">
          <StatusBadge status={toBadgeStatus(row.disposition)} label={row.disposition} />
          {row.rejectedCustodyStatus && (
            <div className="text-[11px] text-muted-foreground">
              Custody: {row.rejectedCustodyStatus}
            </div>
          )}
        </div>
      ),
    },
    {
      id: "qty",
      header: "Qty",
      cell: (row) => <span className="tabular-nums font-medium">{row.inspectedQty}</span>,
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => <StatusBadge status={toBadgeStatus(row.status)} label={row.status} />,
    },
    {
      id: "evidence",
      header: "Evidence",
      cell: (row) => <Badge variant="outline">{row.evidenceCount} file(s)</Badge>,
    },
    {
      id: "inspectedAt",
      header: "Inspected (IST)",
      cell: (row) => (
        <span className="text-xs text-muted-foreground">
          {formatIstDateTime(row.inspectedAt)}
        </span>
      ),
    },
    {
      id: "open",
      header: "",
      cell: (row) => (
        <Button asChild size="sm" variant="outline">
          <Link href={`/returns/qc/${row.id}`}>
            Detail <ArrowRight className="ml-1 h-3.5 w-3.5" />
          </Link>
        </Button>
      ),
    },
  ];

  const totalPages = Math.max(1, Math.ceil(totalInspections / pageSize));

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="QC Inspections"
          description="Inspect physically received return units, assign warehouse dispositions, and review inspection history."
          breadcrumbs={[{ label: "Returns", href: "/returns" }, { label: "QC Inspections" }]}
        />

        <div className="space-y-8">
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">
                Awaiting QC ({awaitingQc.length})
              </h2>
              <span className="text-xs text-muted-foreground">
                Partial inspections are supported — inspect a subset of received units at any time.
              </span>
            </div>
            <DataTable
              columns={awaitingColumns}
              data={awaitingQc}
              emptyMessage="No physically received units awaiting QC."
            />
          </section>

          <section className="space-y-4">
            <h2 className="text-base font-semibold">Inspection History</h2>
            <div className="flex flex-col gap-3 md:flex-row md:items-center">
              <div className="flex-1">
                <SearchFilterBar
                  searchValue={searchValue}
                  onSearchChange={(val) => {
                    setSearchValue(val);
                    pushFilters({ search: val, page: 1 });
                  }}
                  searchPlaceholder="Search inspection ID, return #, or SKU..."
                />
              </div>
              <div className="w-full md:w-48">
                <Select
                  value={dispositionFilter}
                  onValueChange={(val) => {
                    const nextVal = val ?? "ALL";
                    setDispositionFilter(nextVal);
                    pushFilters({ disposition: nextVal, page: 1 });
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Disposition" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Dispositions</SelectItem>
                    <SelectItem value="RESTOCK">RESTOCK</SelectItem>
                    <SelectItem value="DAMAGED">DAMAGED</SelectItem>
                    <SelectItem value="REPAIR">REPAIR</SelectItem>
                    <SelectItem value="QUARANTINE">QUARANTINE</SelectItem>
                    <SelectItem value="SCRAP">SCRAP</SelectItem>
                    <SelectItem value="CLAIM_REJECTED">CLAIM_REJECTED</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="w-full md:w-40">
                <Select
                  value={statusFilter}
                  onValueChange={(val) => {
                    const nextVal = val ?? "ALL";
                    setStatusFilter(nextVal);
                    pushFilters({ status: nextVal, page: 1 });
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Statuses</SelectItem>
                    <SelectItem value="ACTIVE">ACTIVE</SelectItem>
                    <SelectItem value="REVERSED">REVERSED</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DataTable
              columns={historyColumns}
              data={inspections}
              emptyMessage="No QC inspections recorded yet."
            />

            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Showing {inspections.length} of {totalInspections} inspections (Page {page} of{" "}
                {totalPages})
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => pushFilters({ page: page - 1 })}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => pushFilters({ page: page + 1 })}
                >
                  Next
                </Button>
              </div>
            </div>
          </section>
        </div>

        <Dialog open={!!inspectTarget} onOpenChange={(open) => !open && setInspectTarget(null)}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Record QC Inspection</DialogTitle>
              <DialogDescription>
                {inspectTarget
                  ? `${inspectTarget.returnNumber} · ${inspectTarget.externalSku} (${inspectTarget.remainingQty} remaining to inspect)`
                  : ""}
              </DialogDescription>
            </DialogHeader>

            {inspectTarget && (
              <div className="space-y-4 text-sm">
                <div className="space-y-1.5">
                  <Label>Disposition</Label>
                  <Select
                    value={disposition}
                    onValueChange={(val) => {
                      if (!val) return;
                      setDisposition(val);
                      setConfirmHighImpact(false);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DISPOSITIONS.map((d) => (
                        <SelectItem key={d.value} value={d.value}>
                          {d.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>Inspected Quantity (1 – {inspectTarget.remainingQty})</Label>
                  <Input
                    type="number"
                    min={1}
                    max={inspectTarget.remainingQty}
                    value={inspectedQty}
                    onChange={(e) => setInspectedQty(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>Inspection Notes</Label>
                  <Input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Packaging condition, seal check, defect details..."
                  />
                </div>

                {(disposition === "SCRAP" || disposition === "CLAIM_REJECTED") && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={confirmHighImpact}
                        onChange={(e) => setConfirmHighImpact(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        {disposition === "SCRAP"
                          ? "Confirm SCRAP: units will be written off as non-sellable scrap in the inventory ledger."
                          : "Confirm CLAIM_REJECTED: units enter HELD_REJECTED_CUSTODY with zero warehouse stock increase."}
                      </span>
                    </label>
                  </div>
                )}

                {formError && (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {formError}
                  </div>
                )}
              </div>
            )}

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setInspectTarget(null)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button onClick={handleRecordInspection} disabled={isPending}>
                {isPending ? "Recording..." : "Submit QC Inspection"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ContentContainer>
    </AppShell>
  );
}
