"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ExternalLink,
  FileImage,
  RotateCcw,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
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
import {
  getQcEvidenceSignedUrlAction,
  recordRejectedClaimCustodyOutcomeAction,
  reverseReturnInspectionAction,
} from "@/actions/returns";
import { formatInr, formatIstDateTime, toBadgeStatus } from "@/lib/returns/serializers";

export interface QcInspectionDetailData {
  id: string;
  disposition: string;
  status: string;
  rejectedCustodyStatus: string | null;
  inspectedQty: number;
  notes: string | null;
  inspectedAt: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  returnRequest: {
    id: string;
    returnNumber: string;
    returnType: string;
    orderId: string;
    externalOrderId: string;
    channel: string;
  };
  product: {
    internalSku: string;
    title: string;
  };
  warehouse: {
    code: string;
    name: string;
  };
  movements: {
    id: string;
    movementRole: string;
    stockBucket: string;
    qtyDelta: number;
    beforeQty: number;
    afterQty: number;
    sourceEventType: string;
    createdAt: string | null;
  }[];
  dispatchAllocations: {
    id: string;
    allocationSeq: number;
    allocatedQty: number;
    unitCostSnapshot: string;
  }[];
  qcEvidence: {
    id: string;
    mimeType: string;
    fileSizeBytes: number;
    caption: string | null;
    storageBucket: string;
    createdAt: string | null;
  }[];
}

export function QcInspectionDetailClient({ data }: { data: QcInspectionDetailData }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Reversal state
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState("");

  // Rejected custody outcome state
  const [custodyOutcome, setCustodyOutcome] = useState("RETURNED_TO_BUYER");
  const [custodyNotes, setCustodyNotes] = useState("");

  // Private evidence upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [evidenceCaption, setEvidenceCaption] = useState("");
  const [uploading, setUploading] = useState(false);

  const canReverse = data.status === "ACTIVE";
  const canRecordRejectedOutcome =
    data.status === "ACTIVE" &&
    data.disposition === "CLAIM_REJECTED" &&
    data.rejectedCustodyStatus === "HELD_REJECTED_CUSTODY";

  function handleReverse() {
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      const res = await reverseReturnInspectionAction({
        returnInspectionId: data.id,
        reason: reverseReason.trim() || "QC inspection reversed by workspace owner",
        idempotencyKey: `ui-reverse-qc-${data.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setReverseOpen(false);
        setErrorMsg(res.error);
        return;
      }
      setReverseOpen(false);
      setSuccessMsg("QC inspection reversed safely and compensating ledger entries recorded.");
      router.refresh();
    });
  }

  function handleRecordCustodyOutcome() {
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      const res = await recordRejectedClaimCustodyOutcomeAction({
        returnInspectionId: data.id,
        rejectedCustodyStatus: custodyOutcome as never,
        notes: custodyNotes.trim() || null,
        idempotencyKey: `ui-custody-${data.id}-${crypto.randomUUID()}`,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setSuccessMsg(`Rejected custody outcome updated to ${custodyOutcome}.`);
      router.refresh();
    });
  }

  async function handleUploadEvidence(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!selectedFile) {
      setErrorMsg("Select a JPEG, PNG, WebP, or PDF file (max 5 MB) to upload.");
      return;
    }
    if (selectedFile.size > 5 * 1024 * 1024) {
      setErrorMsg("File exceeds the 5 MB QC evidence limit.");
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("returnInspectionId", data.id);
      formData.append("file", selectedFile);
      if (evidenceCaption.trim()) formData.append("caption", evidenceCaption.trim());
      formData.append("idempotencyKey", `ui-qc-ev-${data.id}-${crypto.randomUUID()}`);

      const res = await fetch("/api/returns/qc-evidence", {
        method: "POST",
        body: formData,
      });
      const json = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error ?? "Failed to upload private QC evidence.");
        return;
      }
      setSelectedFile(null);
      setEvidenceCaption("");
      setSuccessMsg("Private QC evidence uploaded to oms-qc-evidence.");
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  function handleOpenSignedUrl(qcEvidenceId: string) {
    setErrorMsg(null);
    startTransition(async () => {
      const res = await getQcEvidenceSignedUrlAction({
        qcEvidenceId,
        expiresInSeconds: 300,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      window.open(res.data.signedUrl, "_blank", "noopener,noreferrer");
    });
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`QC Inspection ${data.id}`}
          description={`${data.product.title} (SKU: ${data.product.internalSku}) · Qty ${data.inspectedQty}`}
          breadcrumbs={[
            { label: "Returns", href: "/returns" },
            { label: "QC Inspections", href: "/returns/qc" },
            { label: data.id },
          ]}
          actions={
            canReverse ? (
              <Button variant="destructive" size="sm" onClick={() => setReverseOpen(true)}>
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Reverse Inspection
              </Button>
            ) : undefined
          }
        />

        {errorMsg && (
          <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <div className="flex items-center gap-2 font-medium">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          </div>
        )}
        {successMsg && (
          <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
            {successMsg}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <DetailSection title="Inventory Ledger Movements">
              {data.movements.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  No stock bucket movements (expected for CLAIM_REJECTED inspections).
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  {data.movements.map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border p-2.5"
                    >
                      <div>
                        <span className="font-semibold">{m.movementRole}</span> ·{" "}
                        <Badge variant="outline">{m.stockBucket}</Badge>{" "}
                        <span className="text-muted-foreground">({m.sourceEventType})</span>
                      </div>
                      <div className="tabular-nums">
                        Delta{" "}
                        <span className="font-semibold">
                          {m.qtyDelta >= 0 ? `+${m.qtyDelta}` : m.qtyDelta}
                        </span>{" "}
                        ({m.beforeQty} → {m.afterQty})
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </DetailSection>

            <DetailSection title="FIFO Dispatch Cost Allocations">
              {data.dispatchAllocations.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  No dispatch cost allocations linked to this inspection.
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  {data.dispatchAllocations.map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between rounded border p-2.5"
                    >
                      <span>Allocation #{a.allocationSeq}</span>
                      <span className="tabular-nums">
                        Qty {a.allocatedQty} @ {formatInr(a.unitCostSnapshot)}/unit
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </DetailSection>

            <DetailSection title="Private QC Evidence (oms-qc-evidence)">
              <form onSubmit={handleUploadEvidence} className="mb-4 space-y-3 rounded border p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="qc-evidence-file">File (JPEG, PNG, WebP, PDF · max 5 MB)</Label>
                    <Input
                      id="qc-evidence-file"
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="qc-evidence-caption">Caption (optional)</Label>
                    <Input
                      id="qc-evidence-caption"
                      value={evidenceCaption}
                      onChange={(e) => setEvidenceCaption(e.target.value)}
                      placeholder="Damaged box / torn seal photo"
                    />
                  </div>
                </div>
                <Button type="submit" size="sm" disabled={uploading}>
                  <Upload className="mr-1.5 h-3.5 w-3.5" />
                  {uploading ? "Uploading..." : "Upload Private Evidence"}
                </Button>
              </form>

              {data.qcEvidence.length === 0 ? (
                <div className="text-xs text-muted-foreground">No QC evidence uploaded yet.</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {data.qcEvidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border p-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <FileImage className="h-4 w-4 text-muted-foreground" />
                        <div>
                          <div className="font-medium">{ev.caption || ev.id}</div>
                          <div className="text-muted-foreground">
                            {ev.mimeType} · {(ev.fileSizeBytes / 1024).toFixed(1)} KB ·{" "}
                            {formatIstDateTime(ev.createdAt)}
                          </div>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isPending}
                        onClick={() => handleOpenSignedUrl(ev.id)}
                      >
                        <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                        Open Signed URL
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </DetailSection>
          </div>

          <div className="space-y-6">
            <DetailSection title="Inspection Summary">
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Status</dt>
                  <dd>
                    <StatusBadge status={toBadgeStatus(data.status)} label={data.status} />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Disposition</dt>
                  <dd>
                    <StatusBadge
                      status={toBadgeStatus(data.disposition)}
                      label={data.disposition}
                    />
                  </dd>
                </div>
                {data.rejectedCustodyStatus && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Rejected Custody</dt>
                    <dd className="text-xs font-medium">{data.rejectedCustodyStatus}</dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Inspected Qty</dt>
                  <dd className="font-medium tabular-nums">{data.inspectedQty}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Warehouse</dt>
                  <dd>
                    {data.warehouse.name} ({data.warehouse.code})
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Return</dt>
                  <dd>
                    <Link
                      href={`/returns/${data.returnRequest.id}`}
                      className="text-primary hover:underline"
                    >
                      {data.returnRequest.returnNumber}
                    </Link>
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Order</dt>
                  <dd>
                    <Link
                      href={`/orders/${data.returnRequest.orderId}`}
                      className="text-primary hover:underline"
                    >
                      {data.returnRequest.externalOrderId}
                    </Link>
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Inspected At</dt>
                  <dd className="text-xs">{formatIstDateTime(data.inspectedAt)}</dd>
                </div>
                {data.reversedAt && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Reversed At</dt>
                    <dd className="text-xs">{formatIstDateTime(data.reversedAt)}</dd>
                  </div>
                )}
                {data.reversalReason && (
                  <div>
                    <dt className="text-muted-foreground">Reversal Reason</dt>
                    <dd className="mt-0.5 text-xs">{data.reversalReason}</dd>
                  </div>
                )}
              </dl>
            </DetailSection>

            {canRecordRejectedOutcome && (
              <DetailSection title="Claim-Rejected Custody Outcome">
                <div className="space-y-3 text-sm">
                  <div className="space-y-1">
                    <Label>Final Custody Outcome</Label>
                    <Select
                      value={custodyOutcome}
                      onValueChange={(val) => val && setCustodyOutcome(val)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="RETURNED_TO_BUYER">RETURNED_TO_BUYER</SelectItem>
                        <SelectItem value="RETURNED_TO_MARKETPLACE">
                          RETURNED_TO_MARKETPLACE
                        </SelectItem>
                        <SelectItem value="DISPOSED_BY_SELLER">DISPOSED_BY_SELLER</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>Custody Notes</Label>
                    <Input
                      value={custodyNotes}
                      onChange={(e) => setCustodyNotes(e.target.value)}
                      placeholder="Courier AWB / disposal reference"
                    />
                  </div>
                  <Button
                    size="sm"
                    className="w-full"
                    disabled={isPending}
                    onClick={handleRecordCustodyOutcome}
                  >
                    Record Custody Outcome
                  </Button>
                </div>
              </DetailSection>
            )}
          </div>
        </div>

        <Dialog open={reverseOpen} onOpenChange={setReverseOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-destructive">
                <AlertTriangle className="h-5 w-5" />
                Reverse QC Inspection
              </DialogTitle>
              <DialogDescription>
                Reversal appends compensating inventory movements and restores awaiting-QC
                capacity. Reversal is automatically blocked if the restocked/damaged stock has
                already been consumed.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label>Reversal Reason</Label>
              <Input
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="e.g. Miscounted units / wrong disposition selected"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setReverseOpen(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={handleReverse} disabled={isPending}>
                {isPending ? "Reversing..." : "Confirm Reversal"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ContentContainer>
    </AppShell>
  );
}
