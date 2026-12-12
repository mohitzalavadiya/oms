"use client";

import Link from "next/link";
import { buildFormulaSafeCsv } from "@oms/shared";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SerializedPicklistBatch } from "@/lib/fulfilment/serializers";
import { ArrowLeft, Download } from "lucide-react";

interface PicklistDetailClientProps {
  batch: SerializedPicklistBatch;
}

export default function PicklistDetailClient({
  batch,
}: PicklistDetailClientProps) {
  function downloadCsv() {
    const csv = buildFormulaSafeCsv(
      [
        "pickBatchId",
        "warehouseCode",
        "stage",
        "skuKey",
        "internalSku",
        "externalSku",
        "title",
        "allocatedQty",
        "packedQty",
        "remainingToPackQty",
      ],
      batch.skuLines.map((line) => [
        batch.pickBatchId,
        batch.warehouseCode,
        batch.internalStatus,
        line.skuKey,
        line.internalSku ?? "",
        line.externalSku,
        line.title ?? "",
        line.allocatedQty,
        line.packedQty,
        line.remainingToPackQty,
      ])
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `picklist-${batch.warehouseCode}-${batch.internalStatus}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`Pick Batch — ${batch.warehouseCode} (${batch.internalStatus})`}
          description={`${batch.shipmentCount} shipment(s) · ${batch.totalAllocatedQty} allocated · ${batch.totalRemainingToPackQty} remaining to pack`}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={downloadCsv}>
                <Download className="mr-1.5 h-4 w-4" />
                Export Formula-Safe CSV
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href="/fulfilment/picklists">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  All Picklists
                </Link>
              </Button>
            </div>
          }
        />

        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Aggregated SKU Pick List ({batch.skuLines.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">SKU</th>
                    <th className="py-2 pr-3">Title</th>
                    <th className="py-2 pr-3">Allocated</th>
                    <th className="py-2 pr-3">Packed</th>
                    <th className="py-2 pr-3">Remaining</th>
                    <th className="py-2">Shipments</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batch.skuLines.map((line) => (
                    <tr key={line.skuKey}>
                      <td className="py-2.5 pr-3 font-mono font-semibold">
                        {line.internalSku ?? line.externalSku}
                      </td>
                      <td className="py-2.5 pr-3">{line.title ?? "—"}</td>
                      <td className="py-2.5 pr-3">{line.allocatedQty}</td>
                      <td className="py-2.5 pr-3">{line.packedQty}</td>
                      <td className="py-2.5 pr-3 font-semibold text-indigo-700">
                        {line.remainingToPackQty}
                      </td>
                      <td className="py-2.5">{line.shipmentCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Shipments in Batch ({batch.shipments.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="divide-y divide-slate-100 text-xs">
              {batch.shipments.map((s) => (
                <div
                  key={s.shipmentId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                >
                  <div>
                    <Link
                      href={`/fulfilment/shipments/${s.shipmentId}`}
                      className="font-mono font-semibold text-indigo-600 hover:underline"
                    >
                      {s.shipmentId}
                    </Link>
                    <span className="ml-2 text-slate-500">
                      Order {s.externalOrderId} ({s.channel}) · {s.packedQty}/
                      {s.allocatedQty} packed
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={s.isReady ? "default" : "secondary"}>
                      {s.isReady ? "READY" : "NOT READY"}
                    </Badge>
                    <StatusBadge status={s.internalStatus} />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </ContentContainer>
    </AppShell>
  );
}
