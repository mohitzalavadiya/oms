"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { EmptyState } from "@/components/shared/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SerializedInventoryMovement } from "@/lib/inventory/serializers";
import { ArrowLeft, History } from "lucide-react";

interface StockMovementsClientProps {
  movements: SerializedInventoryMovement[];
  variantMetaById: Record<
    string,
    { internalSku: string; productTitle: string; productId: string }
  >;
}

type BucketTab = "ALL" | "ON_HAND" | "RESERVED" | "DAMAGED" | "SAFETY_STOCK";

export default function StockMovementsClient({
  movements,
  variantMetaById,
}: StockMovementsClientProps) {
  const [bucketTab, setBucketTab] = useState<BucketTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const filteredMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return movements.filter((row) => {
      if (bucketTab !== "ALL" && row.stockBucket !== bucketTab) {
        return false;
      }
      if (!q) return true;
      const meta = variantMetaById[row.productVariantId];
      return (
        (meta?.internalSku ?? "").toLowerCase().includes(q) ||
        (meta?.productTitle ?? "").toLowerCase().includes(q) ||
        row.sourceEventType.toLowerCase().includes(q) ||
        (row.notes ?? "").toLowerCase().includes(q)
      );
    });
  }, [movements, bucketTab, searchQuery, variantMetaById]);

  const columns: DataTableColumn<SerializedInventoryMovement>[] = [
    {
      id: "createdAt",
      header: "Timestamp",
      cell: (row) => (
        <span className="text-xs text-slate-600">
          {new Date(row.createdAt).toLocaleString("en-IN", {
            timeZone: "Asia/Kolkata",
          })}
        </span>
      ),
    },
    {
      id: "sku",
      header: "SKU / Product",
      cell: (row) => {
        const meta = variantMetaById[row.productVariantId];
        return meta ? (
          <div>
            <Link
              href={`/products/${meta.productId}`}
              className="font-mono text-xs font-semibold text-slate-900 hover:text-indigo-600 hover:underline"
            >
              {meta.internalSku}
            </Link>
            <p className="text-xs text-slate-500">{meta.productTitle}</p>
          </div>
        ) : (
          <span className="font-mono text-xs text-slate-500">
            {row.productVariantId}
          </span>
        );
      },
    },
    {
      id: "bucket",
      header: "Bucket",
      cell: (row) => (
        <Badge variant="outline" className="font-mono text-xs">
          {row.stockBucket}
        </Badge>
      ),
    },
    {
      id: "sourceEventType",
      header: "Source",
      cell: (row) => (
        <span className="text-xs font-medium text-slate-700">
          {row.sourceEventType}
        </span>
      ),
    },
    {
      id: "qtyDelta",
      header: "Delta",
      cell: (row) => (
        <span
          className={`font-mono text-xs font-semibold ${
            row.qtyDelta >= 0 ? "text-emerald-700" : "text-red-700"
          }`}
        >
          {row.qtyDelta >= 0 ? `+${row.qtyDelta}` : row.qtyDelta}
        </span>
      ),
    },
    {
      id: "afterQty",
      header: "Balance After",
      cell: (row) => (
        <span className="font-mono text-xs font-medium text-slate-900">
          {row.afterQty}
        </span>
      ),
    },
    {
      id: "notes",
      header: "Notes",
      cell: (row) => (
        <span className="text-xs text-slate-500">{row.notes ?? "—"}</span>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Inventory Movement Ledger"
          description="Immutable append-only audit trail of all bucket movements in this workspace."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href="/inventory">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back to Inventory
              </Link>
            </Button>
          }
        />

        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Tabs
              value={bucketTab}
              onValueChange={(val) => setBucketTab(val as BucketTab)}
            >
              <TabsList>
                <TabsTrigger value="ALL">All ({movements.length})</TabsTrigger>
                <TabsTrigger value="ON_HAND">ON_HAND</TabsTrigger>
                <TabsTrigger value="RESERVED">RESERVED</TabsTrigger>
                <TabsTrigger value="DAMAGED">DAMAGED</TabsTrigger>
                <TabsTrigger value="SAFETY_STOCK">SAFETY_STOCK</TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="w-full sm:w-72">
              <SearchFilterBar
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search SKU, source, notes..."
              />
            </div>
          </div>

          {filteredMovements.length === 0 ? (
            <EmptyState
              icon={History}
              title={
                movements.length === 0
                  ? "No inventory movements recorded yet"
                  : "No matching movements"
              }
              description={
                movements.length === 0
                  ? "Stock movements appear here automatically when you record opening stock, receipts, adjustments, or reservations."
                  : "Try clearing or adjusting your search query or bucket filter."
              }
            />
          ) : (
            <DataTable
              columns={columns}
              data={filteredMovements}
              keyExtractor={(row) => row.id}
            />
          )}
        </div>
      </ContentContainer>
    </AppShell>
  );
}
