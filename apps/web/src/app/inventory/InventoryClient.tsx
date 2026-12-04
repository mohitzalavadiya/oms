"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  adjustSafetyStockAction,
  ensureWarehouseAction,
  importOpeningStockAction,
  recordDamageCorrectionAction,
  recordDamageWriteoffAction,
  recordManualStockAdjustmentAction,
  recordStockReceiptAction,
} from "@/actions/inventory";
import type {
  SerializedInventoryBalance,
  SerializedWarehouse,
} from "@/lib/inventory/serializers";
import {
  normalizeInventoryOperationNotes,
  resolveInventoryDraftIdempotencyKey,
  type InventoryDraftKeyState,
  type InventoryFormOperation,
} from "@/lib/inventory/form-state";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Layers,
  PackageCheck,
  Warehouse,
} from "lucide-react";

interface VariantOption {
  id: string;
  internalSku: string;
  title: string | null;
  productTitle: string;
}

interface InventoryClientProps {
  warehouse: SerializedWarehouse | null;
  balances: SerializedInventoryBalance[];
  variantOptions: VariantOption[];
}

type StockFilterTab = "ALL" | "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK";
type OperationType = InventoryFormOperation;

export default function InventoryClient({
  warehouse,
  balances,
  variantOptions,
}: InventoryClientProps) {
  const router = useRouter();
  const [statusTab, setStatusTab] = useState<StockFilterTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Warehouse initialization
  const [warehouseBusy, setWarehouseBusy] = useState(false);

  // Stock ledger operation form
  const [operation, setOperation] = useState<OperationType>("OPENING_STOCK");
  const [selectedVariantId, setSelectedVariantId] = useState<string>(
    variantOptions[0]?.id ?? ""
  );
  const [qtyInput, setQtyInput] = useState("");
  const [safetyInitInput, setSafetyInitInput] = useState("0");
  const [notes, setNotes] = useState("");
  const [opBusy, setOpBusy] = useState(false);
  const draftKeyRef = useRef<InventoryDraftKeyState | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const filteredBalances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return balances.filter((row) => {
      if (statusTab !== "ALL" && row.stockStatus !== statusTab) {
        return false;
      }
      if (!q) return true;
      return (
        row.internalSku.toLowerCase().includes(q) ||
        row.productTitle.toLowerCase().includes(q) ||
        (row.variantTitle ?? "").toLowerCase().includes(q) ||
        row.warehouseCode.toLowerCase().includes(q)
      );
    });
  }, [balances, statusTab, searchQuery]);

  const totalOnHand = balances.reduce((sum, b) => sum + b.onHandQty, 0);
  const totalSellable = balances.reduce((sum, b) => sum + b.sellableQty, 0);
  const totalReserved = balances.reduce((sum, b) => sum + b.reservedQty, 0);
  const totalMarketplaceAvail = balances.reduce(
    (sum, b) => sum + b.marketplaceAvailableQty,
    0
  );
  const attentionCount = balances.filter(
    (b) => b.stockStatus === "LOW_STOCK" || b.stockStatus === "OUT_OF_STOCK"
  ).length;

  async function handleInitializeWarehouse() {
    setFeedback(null);
    setWarehouseBusy(true);
    try {
      const res = await ensureWarehouseAction({});
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to initialize warehouse.",
        });
        return;
      }
      setFeedback({ type: "success", text: "Default warehouse initialized." });
      router.refresh();
    } finally {
      setWarehouseBusy(false);
    }
  }

  async function handleStockOperation(e: FormEvent) {
    e.preventDefault();
    if (!selectedVariantId || opBusy) return;
    setFeedback(null);
    setOpBusy(true);

    try {
      const resolvedDraft = resolveInventoryDraftIdempotencyKey(
        draftKeyRef.current,
        {
          operation,
          warehouseId: warehouse?.id,
          productVariantId: selectedVariantId,
          qtyInput,
          safetyInitInput,
          notes,
        },
        (op) =>
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? `ui-${op.toLowerCase()}-${crypto.randomUUID()}`
            : `ui-${op.toLowerCase()}-${Date.now()}`
      );
      draftKeyRef.current = resolvedDraft;

      const { idempotencyKey } = resolvedDraft;
      const qty = Number(qtyInput);
      const normalizedNotes = normalizeInventoryOperationNotes(operation, notes);

      let res;
      switch (operation) {
        case "OPENING_STOCK":
          res = await importOpeningStockAction({
            warehouseId: warehouse?.id,
            productVariantId: selectedVariantId,
            onHandQty: qty,
            safetyStockQty: Number(safetyInitInput || 0),
            idempotencyKey,
          });
          break;
        case "STOCK_RECEIPT":
          res = await recordStockReceiptAction({
            warehouseId: warehouse?.id,
            productVariantId: selectedVariantId,
            qty,
            idempotencyKey,
            notes: normalizedNotes,
          });
          break;
        case "MANUAL_ADJUSTMENT":
          res = await recordManualStockAdjustmentAction({
            warehouseId: warehouse?.id,
            productVariantId: selectedVariantId,
            qtyDelta: qty,
            idempotencyKey,
            notes: normalizedNotes,
          });
          break;
        case "DAMAGE_CORRECTION":
          res = await recordDamageCorrectionAction({
            warehouseId: warehouse?.id,
            productVariantId: selectedVariantId,
            qtyDelta: qty,
            idempotencyKey,
            notes: normalizedNotes,
          });
          break;
        case "DAMAGE_WRITEOFF":
          res = await recordDamageWriteoffAction({
            warehouseId: warehouse?.id,
            productVariantId: selectedVariantId,
            qty,
            idempotencyKey,
            notes: normalizedNotes,
          });
          break;
        case "SAFETY_STOCK":
          res = await adjustSafetyStockAction({
            warehouseId: warehouse?.id,
            productVariantId: selectedVariantId,
            qtyDelta: qty,
            idempotencyKey,
            notes: normalizedNotes,
          });
          break;
      }

      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Stock operation failed.",
        });
        return;
      }

      draftKeyRef.current = null;
      setQtyInput("");
      setNotes("");
      setFeedback({
        type: "success",
        text: res.message ?? "Inventory movement recorded.",
      });
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        text: "Network or unexpected error while recording movement. You can safely retry.",
      });
    } finally {
      setOpBusy(false);
    }
  }

  const columns: DataTableColumn<SerializedInventoryBalance>[] = [
    {
      id: "sku",
      header: "SKU / Product",
      cell: (row) => (
        <div>
          <Link
            href={`/products/${row.productId}`}
            className="font-mono text-xs font-semibold text-slate-900 hover:text-indigo-600 hover:underline"
          >
            {row.internalSku}
          </Link>
          <p className="text-xs text-slate-500">
            {row.productTitle}
            {row.variantTitle ? ` · ${row.variantTitle}` : ""}
          </p>
        </div>
      ),
    },
    {
      id: "warehouse",
      header: "Warehouse",
      cell: (row) => (
        <span className="font-mono text-xs text-slate-600">
          {row.warehouseCode}
        </span>
      ),
    },
    {
      id: "onHand",
      header: "On Hand",
      cell: (row) => <span className="font-medium">{row.onHandQty}</span>,
    },
    {
      id: "damaged",
      header: "Damaged",
      cell: (row) => <span className="text-slate-600">{row.damagedQty}</span>,
    },
    {
      id: "reserved",
      header: "Reserved",
      cell: (row) => <span className="text-slate-600">{row.reservedQty}</span>,
    },
    {
      id: "sellable",
      header: "Sellable",
      cell: (row) => (
        <span className="font-semibold text-slate-900">{row.sellableQty}</span>
      ),
    },
    {
      id: "safety",
      header: "Safety",
      cell: (row) => (
        <span className="text-slate-600">{row.safetyStockQty}</span>
      ),
    },
    {
      id: "marketplace",
      header: "Mkt Avail",
      cell: (row) => (
        <span className="font-semibold text-indigo-700">
          {row.marketplaceAvailableQty}
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => <StatusBadge status={row.stockStatus} />,
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Inventory Ledger"
          description={
            warehouse
              ? `Warehouse: ${warehouse.name} (${warehouse.code}) · Derived quantities follow frozen OMS inventory invariants.`
              : "Initialize your workspace warehouse and record opening stock or ledger adjustments."
          }
          actions={
            <div className="flex items-center gap-2">
              {!warehouse && (
                <Button
                  size="sm"
                  onClick={handleInitializeWarehouse}
                  disabled={warehouseBusy}
                >
                  <Warehouse className="mr-1.5 h-4 w-4" />
                  {warehouseBusy ? "Initializing..." : "Initialize Warehouse"}
                </Button>
              )}
              <Button variant="outline" size="sm" asChild>
                <Link href="/inventory/movements">
                  Movement Ledger
                  <ArrowRight className="ml-1.5 h-4 w-4" />
                </Link>
              </Button>
            </div>
          }
        />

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

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            title="On-Hand Units"
            value={totalOnHand}
            description={`${balances.length} tracked SKU balance(s)`}
            icon={Layers}
          />
          <StatCard
            title="Sellable Units"
            value={totalSellable}
            description="On Hand − Damaged"
            icon={PackageCheck}
          />
          <StatCard
            title="Marketplace Available"
            value={totalMarketplaceAvail}
            description={`${totalReserved} reserved · safety subtracted`}
            icon={Warehouse}
          />
          <StatCard
            title="Low / Out of Stock"
            value={attentionCount}
            description="SKUs needing replenishment"
            icon={AlertTriangle}
          />
        </div>

        {/* Stock Ledger Operation Card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Record Inventory Movement</CardTitle>
          </CardHeader>
          <CardContent>
            {variantOptions.length === 0 ? (
              <p className="text-sm text-slate-500">
                Create a product and variant in the{" "}
                <Link
                  href="/products/new"
                  className="font-medium text-indigo-600 hover:underline"
                >
                  Catalog
                </Link>{" "}
                before recording stock movements.
              </p>
            ) : (
              <form
                onSubmit={handleStockOperation}
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5"
              >
                <div className="space-y-1">
                  <Label htmlFor="opType">Operation</Label>
                  <select
                    id="opType"
                    value={operation}
                    onChange={(e) => {
                      const nextOp = e.target.value as OperationType;
                      setOperation(nextOp);
                      if (nextOp === "OPENING_STOCK") {
                        setNotes("");
                      }
                    }}
                    className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 py-1 text-sm"
                  >
                    <option value="OPENING_STOCK">Opening Stock</option>
                    <option value="STOCK_RECEIPT">Stock Receipt (+)</option>
                    <option value="MANUAL_ADJUSTMENT">Manual Adjustment (±)</option>
                    <option value="DAMAGE_CORRECTION">Damage Correction (±)</option>
                    <option value="DAMAGE_WRITEOFF">Damage Write-off</option>
                    <option value="SAFETY_STOCK">Safety Stock (±)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="opVariant">SKU / Variant</Label>
                  <select
                    id="opVariant"
                    value={selectedVariantId}
                    onChange={(e) => setSelectedVariantId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 py-1 text-sm"
                  >
                    {variantOptions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.internalSku} — {v.productTitle}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="opQty">
                    {operation === "MANUAL_ADJUSTMENT" ||
                    operation === "DAMAGE_CORRECTION" ||
                    operation === "SAFETY_STOCK"
                      ? "Qty Delta (±)"
                      : "Quantity"}
                  </Label>
                  <Input
                    id="opQty"
                    type="number"
                    required
                    value={qtyInput}
                    onChange={(e) => setQtyInput(e.target.value)}
                    placeholder="e.g. 25"
                  />
                </div>

                {operation === "OPENING_STOCK" ? (
                  <div className="space-y-1">
                    <Label htmlFor="opSafety">Safety Stock</Label>
                    <Input
                      id="opSafety"
                      type="number"
                      min="0"
                      value={safetyInitInput}
                      onChange={(e) => setSafetyInitInput(e.target.value)}
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor="opNotes">Notes</Label>
                    <Input
                      id="opNotes"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Optional audit note"
                    />
                  </div>
                )}

                <div className="flex items-end">
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={opBusy || qtyInput.trim() === ""}
                  >
                    {opBusy ? "Recording..." : "Record Movement"}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        {/* Balances Table */}
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Tabs
              value={statusTab}
              onValueChange={(val) => setStatusTab(val as StockFilterTab)}
            >
              <TabsList>
                <TabsTrigger value="ALL">All ({balances.length})</TabsTrigger>
                <TabsTrigger value="IN_STOCK">In Stock</TabsTrigger>
                <TabsTrigger value="LOW_STOCK">Low Stock</TabsTrigger>
                <TabsTrigger value="OUT_OF_STOCK">Out of Stock</TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="w-full sm:w-72">
              <SearchFilterBar
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search SKU, product, warehouse..."
              />
            </div>
          </div>

          {filteredBalances.length === 0 ? (
            <EmptyState
              icon={Layers}
              title={
                balances.length === 0
                  ? "No inventory balances yet"
                  : "No matching inventory rows"
              }
              description={
                balances.length === 0
                  ? "Record opening stock or a stock receipt above to create your first SKU balance."
                  : "Try clearing or adjusting your search query or stock filter."
              }
            />
          ) : (
            <DataTable
              columns={columns}
              data={filteredBalances}
              keyExtractor={(row) => row.id}
            />
          )}
        </div>
      </ContentContainer>
    </AppShell>
  );
}
