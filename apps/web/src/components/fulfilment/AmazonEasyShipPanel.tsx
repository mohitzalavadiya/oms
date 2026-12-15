"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export interface AmazonEasyShipPanelProps {
  readonly orderId: string;
  readonly shipmentId: string;
  readonly scheduleId?: string | null;
  readonly scheduleState?: string | null;
  readonly externalShipmentId?: string | null;
  readonly documentId?: string | null;
  readonly documentState?: string | null;
}

export function AmazonEasyShipPanel({
  scheduleId,
  scheduleState,
  externalShipmentId,
  documentId,
  documentState,
}: AmazonEasyShipPanelProps) {
  const [lengthCm, setLengthCm] = useState("20");
  const [widthCm, setWidthCm] = useState("15");
  const [heightCm, setHeightCm] = useState("10");
  const [weightKg, setWeightKg] = useState("0.500");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isScheduled = scheduleState === "SUCCEEDED" && Boolean(externalShipmentId);
  const isProcessing =
    documentState === "CLAIMED" ||
    documentState === "FEED_SUBMITTED" ||
    documentState === "POLLING";
  const isExpired = documentState === "EXPIRED_DELETED";
  const isFailed = documentState === "FAILED_PERMANENT";
  const canDownload = documentState === "DOCUMENT_AVAILABLE" && Boolean(documentId);

  async function handleRequestLabel() {
    if (!scheduleId) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/integrations/amazon/easy-ship/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scheduleId,
          documentType: "ShippingLabel",
          idempotencyKey: `easyship-doc-${scheduleId}-ShippingLabel`,
        }),
      });
      const data = (await res.json()) as { state?: string; error?: string };
      if (!res.ok) {
        setStatusMessage(data.error ?? "Failed to request shipping label.");
      } else {
        setStatusMessage(`Document request status: ${data.state ?? "FEED_SUBMITTED"}`);
      }
    } catch {
      setStatusMessage("Network error while requesting Easy Ship label.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Amazon Easy Ship"
      className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Amazon Easy Ship (India)</h2>
          <p className="text-xs text-slate-500">
            Schedule pickup and retrieve Amazon Easy Ship shipping labels.
          </p>
        </div>
        {scheduleState && (
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
            {scheduleState}
          </span>
        )}
      </div>

      {!isScheduled && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="text-xs font-medium text-slate-700">
            Length (cm)
            <input
              type="number"
              min="1"
              step="0.1"
              value={lengthCm}
              onChange={(e) => setLengthCm(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Width (cm)
            <input
              type="number"
              min="1"
              step="0.1"
              value={widthCm}
              onChange={(e) => setWidthCm(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Height (cm)
            <input
              type="number"
              min="1"
              step="0.1"
              value={heightCm}
              onChange={(e) => setHeightCm(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Weight (kg)
            <input
              type="number"
              min="0.011"
              max="22"
              step="0.001"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </label>
        </div>
      )}

      {isScheduled && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={handleRequestLabel} disabled={busy || isProcessing}>
            {busy
              ? "Requesting..."
              : isProcessing
                ? "Processing Label..."
                : isFailed || isExpired
                  ? "Retry Shipping Label"
                  : "Request Shipping Label"}
          </Button>
          {canDownload && (
            <a
              href={`/api/integrations/amazon/easy-ship/documents?documentId=${encodeURIComponent(documentId!)}`}
              className="inline-flex items-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Download Shipping Label
            </a>
          )}
          {isExpired && (
            <span className="text-xs font-medium text-amber-700">
              Shipping label expired. Request a new label.
            </span>
          )}
          {isFailed && (
            <span className="text-xs font-medium text-rose-700">
              Shipping label generation failed. You may retry.
            </span>
          )}
        </div>
      )}

      {statusMessage && (
        <p role="status" className="text-xs text-slate-600">
          {statusMessage}
        </p>
      )}
    </section>
  );
}
