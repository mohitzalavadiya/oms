"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SerializedProductWithVariants } from "@/lib/catalog/serializers";
import { Package, Plus, Layers, CheckCircle2, Edit2 } from "lucide-react";

interface ProductsClientProps {
  products: SerializedProductWithVariants[];
  sellableByProductId: Record<string, number>;
}

type StatusTab = "ALL" | "ACTIVE" | "DRAFT" | "INACTIVE" | "ARCHIVED";

export default function ProductsClient({
  products,
  sellableByProductId,
}: ProductsClientProps) {
  const [statusTab, setStatusTab] = useState<StatusTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((product) => {
      if (statusTab !== "ALL" && product.status !== statusTab) {
        return false;
      }
      if (!q) return true;
      const matchesProduct =
        product.title.toLowerCase().includes(q) ||
        (product.brand ?? "").toLowerCase().includes(q) ||
        (product.category ?? "").toLowerCase().includes(q) ||
        (product.hsnCode ?? "").toLowerCase().includes(q);
      const matchesVariant = product.variants.some((v) =>
        v.internalSku.toLowerCase().includes(q)
      );
      return matchesProduct || matchesVariant;
    });
  }, [products, statusTab, searchQuery]);

  const totalVariants = products.reduce((sum, p) => sum + p.variants.length, 0);
  const activeProducts = products.filter((p) => p.status === "ACTIVE").length;
  const totalSellable = Object.values(sellableByProductId).reduce(
    (sum, qty) => sum + qty,
    0
  );

  const columns: DataTableColumn<SerializedProductWithVariants>[] = [
    {
      id: "title",
      header: "Master Product",
      cell: (row) => (
        <div>
          <Link
            href={`/products/${row.id}`}
            className="font-medium text-slate-900 hover:text-indigo-600 hover:underline"
          >
            {row.title}
          </Link>
          <p className="text-xs text-slate-500">
            {row.brand ? `${row.brand} · ` : ""}
            {row.category ?? "Uncategorized"}
          </p>
        </div>
      ),
    },
    {
      id: "variants",
      header: "Variants / SKUs",
      cell: (row) => {
        if (row.variants.length === 0) {
          return <span className="text-xs text-slate-400">No variants</span>;
        }
        const firstSku = row.variants[0]?.internalSku ?? "";
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="font-mono text-xs">
              {firstSku}
            </Badge>
            {row.variants.length > 1 && (
              <span className="text-xs text-slate-500">
                +{row.variants.length - 1} more
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "tax",
      header: "HSN / GST",
      cell: (row) => (
        <span className="text-xs text-slate-600">
          {row.hsnCode ?? "—"} {row.gstRate ? `(${row.gstRate}%)` : ""}
        </span>
      ),
    },
    {
      id: "mrp",
      header: "MRP",
      cell: (row) => {
        const mrps = row.variants
          .map((v) => v.mrp)
          .filter((m): m is string => m !== null);
        if (mrps.length === 0) {
          return <span className="text-xs text-slate-400">—</span>;
        }
        return (
          <span className="text-xs font-medium text-slate-800">
            ₹{mrps[0]}
            {mrps.length > 1 ? ` (${mrps.length} SKUs)` : ""}
          </span>
        );
      },
    },
    {
      id: "stock",
      header: "Sellable Stock",
      cell: (row) => {
        const qty = sellableByProductId[row.id] ?? 0;
        return <span className="font-medium text-slate-900">{qty}</span>;
      },
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => <StatusBadge status={row.status} />,
    },
    {
      id: "actions",
      header: "Actions",
      cell: (row) => (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link href={`/products/${row.id}`}>View</Link>
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link href={`/products/${row.id}/edit`}>
              <Edit2 className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Master Product Catalog"
          description="Manage workspace products, variants, HSN/GST tax codes, MRP, and cost history."
          actions={
            <Button size="sm" asChild>
              <Link href="/products/new">
                <Plus className="mr-1.5 h-4 w-4" />
                Add Master Product
              </Link>
            </Button>
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard
            title="Master Products"
            value={products.length}
            description={`${activeProducts} active`}
            icon={Package}
          />
          <StatCard
            title="Total Variants (SKUs)"
            value={totalVariants}
            description="Workspace internal SKUs"
            icon={CheckCircle2}
          />
          <StatCard
            title="Sellable Units"
            value={totalSellable}
            description="Across all catalog SKUs"
            icon={Layers}
          />
        </div>

        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Tabs
              value={statusTab}
              onValueChange={(val) => setStatusTab(val as StatusTab)}
            >
              <TabsList>
                <TabsTrigger value="ALL">All ({products.length})</TabsTrigger>
                <TabsTrigger value="ACTIVE">Active</TabsTrigger>
                <TabsTrigger value="DRAFT">Draft</TabsTrigger>
                <TabsTrigger value="INACTIVE">Inactive</TabsTrigger>
                <TabsTrigger value="ARCHIVED">Archived</TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="w-full sm:w-72">
              <SearchFilterBar
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search title, SKU, HSN, category..."
              />
            </div>
          </div>

          {filteredProducts.length === 0 ? (
            <EmptyState
              icon={Package}
              title={
                products.length === 0
                  ? "No products in your catalog yet"
                  : "No matching products found"
              }
              description={
                products.length === 0
                  ? "Create your first master product and internal SKU to begin tracking inventory and mapping marketplace listings."
                  : "Try clearing or adjusting your search query or status filter."
              }
              action={
                products.length === 0 ? (
                  <Button size="sm" asChild>
                    <Link href="/products/new">
                      <Plus className="mr-1.5 h-4 w-4" />
                      Add Master Product
                    </Link>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              columns={columns}
              data={filteredProducts}
              keyExtractor={(row) => row.id}
            />
          )}
        </div>
      </ContentContainer>
    </AppShell>
  );
}
