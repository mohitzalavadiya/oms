"use client";

import Link from "next/link";
import { buildFormulaSafeCsv } from "@oms/shared";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SerializedPicklistBatch } from "@/lib/fulfilment/serializers";
import { ClipboardList, Download, Package, Truck } from "lucide-react";

interface PicklistsClientProps {
  batches: SerializedPicklistBatch[];
}

export default function PicklistsClient({ batches }: PicklistsClientProps) {
  const totalShipments = batches.reduce((sum, b) => sum + b.shipmentCount, 0);
  const totalRemaining = batches.reduce(
    (sum, b) => sum + b.totalRemainingToPackQty,
    0
  );

  function downloadBatchCsv(batch: SerializedPicklistBatch) {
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
        "shipmentCount",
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
        line.shipmentCount,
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
          title="Fulfilment Picklists"
          description="Live pick-batches grouped from workspace Shipments (PENDING through READY_TO_DISPATCH) with formula-safe CSV export."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href="/fulfilment/shipments">
                <Truck className="mr-1.5 h-4 w-4" />
                All Shipments
              </Link>
            </Button>
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard
            title="Active Pick Batches"
            value={batches.length}
            description="Grouped by warehouse & stage"
            icon={ClipboardList}
          />
          <StatCard
            title="Queued Shipments"
            value={totalShipments}
            description="PENDING to READY_TO_DISPATCH"
            icon={Truck}
          />
          <StatCard
            title="Units Remaining to Pack"
            value={totalRemaining}
            description="Allocated minus packed"
            icon={Package}
          />
        </div>

        {batches.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8">
            <EmptyState
              icon={ClipboardList}
              title="No active picklist batches"
              description="Allocate items to shipments in /fulfilment/shipments to generate live warehouse pick-batches."
              action={
                <Button size="sm" asChild>
                  <Link href="/fulfilment/shipments">Open Shipments</Link>
                </Button>
              }
            />
          </div>
        ) : (
          <div className="space-y-4">
            {batches.map((batch) => (
              <Card key={batch.pickBatchId}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <CardTitle className="text-base">
                        {batch.warehouseName} ({batch.warehouseCode})
                      </CardTitle>
                      <StatusBadge status={batch.internalStatus} />
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => downloadBatchCsv(batch)}
                      >
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        Export CSV
                      </Button>
                      <Button size="sm" asChild>
                        <Link href={`/fulfilment/picklists/${batch.pickBatchId}`}>
                          View Batch
                        </Link>
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="text-xs text-slate-600">
                  Shipments: <strong>{batch.shipmentCount}</strong> · Distinct
                  SKUs: <strong>{batch.skuLines.length}</strong> · Allocated:{" "}
                  <strong>{batch.totalAllocatedQty}</strong> · Packed:{" "}
                  <strong>{batch.totalPackedQty}</strong> · Remaining:{" "}
                  <strong>{batch.totalRemainingToPackQty}</strong>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </ContentContainer>
    </AppShell>
  );
}
