"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createProductVariantAction,
  updateProductVariantAction,
  updateVariantCostAction,
} from "@/actions/products";
import type {
  SerializedProductCostHistory,
  SerializedProductVariant,
  SerializedProductWithVariants,
} from "@/lib/catalog/serializers";
import type { SerializedInventoryBalance } from "@/lib/inventory/serializers";
import { AlertCircle, ArrowLeft, CheckCircle2, Edit2, Plus } from "lucide-react";

interface ProductDetailClientProps {
  product: SerializedProductWithVariants;
  balances: SerializedInventoryBalance[];
  costHistoryByVariantId: Record<string, SerializedProductCostHistory[]>;
}

export default function ProductDetailClient({
  product,
  balances,
  costHistoryByVariantId,
}: ProductDetailClientProps) {
  const router = useRouter();
  const balanceByVariantId = new Map(balances.map((b) => [b.productVariantId, b]));

  // Add Variant form state
  const [newSku, setNewSku] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newMrp, setNewMrp] = useState("");
  const [newBarcode, setNewBarcode] = useState("");
  const [newWeightGrams, setNewWeightGrams] = useState("");
  const [variantBusy, setVariantBusy] = useState(false);

  // Cost update inline state
  const [selectedCostVariantId, setSelectedCostVariantId] = useState<string>(
    product.variants[0]?.id ?? ""
  );
  const [costPrice, setCostPrice] = useState("");
  const [costReason, setCostReason] = useState("");
  const [costBusy, setCostBusy] = useState(false);
  const [togglingVariantId, setTogglingVariantId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  async function handleAddVariant(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setVariantBusy(true);
    try {
      const res = await createProductVariantAction({
        productId: product.id,
        internalSku: newSku.trim(),
        title: newTitle.trim() || null,
        mrp: newMrp.trim() || null,
        barcode: newBarcode.trim() || null,
        weightGrams: newWeightGrams.trim() !== "" ? Number(newWeightGrams) : null,
        isActive: true,
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to create variant.",
        });
        return;
      }
      setNewSku("");
      setNewTitle("");
      setNewMrp("");
      setNewBarcode("");
      setNewWeightGrams("");
      setFeedback({ type: "success", text: "Variant created successfully." });
      router.refresh();
    } finally {
      setVariantBusy(false);
    }
  }

  async function handleToggleVariantActive(variant: SerializedProductVariant) {
    if (togglingVariantId !== null) return;
    setFeedback(null);
    setTogglingVariantId(variant.id);
    try {
      const res = await updateProductVariantAction({
        variantId: variant.id,
        isActive: !variant.isActive,
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to update variant status.",
        });
        return;
      }
      setFeedback({
        type: "success",
        text: `Variant ${variant.internalSku} marked ${!variant.isActive ? "active" : "inactive"}.`,
      });
      router.refresh();
    } finally {
      setTogglingVariantId(null);
    }
  }

  async function handleUpdateCost(e: FormEvent) {
    e.preventDefault();
    if (!selectedCostVariantId) return;
    setFeedback(null);
    setCostBusy(true);
    try {
      const res = await updateVariantCostAction({
        variantId: selectedCostVariantId,
        costPrice: costPrice.trim(),
        reason: costReason.trim() || null,
      });
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error ?? "Failed to update variant cost.",
        });
        return;
      }
      setCostPrice("");
      setCostReason("");
      setFeedback({ type: "success", text: "Variant cost history updated." });
      router.refresh();
    } finally {
      setCostBusy(false);
    }
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={product.title}
          description={`Master Product · ${product.brand ? `${product.brand} · ` : ""}${product.category ?? "Uncategorized"}`}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/products">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Catalog
                </Link>
              </Button>
              <Button size="sm" asChild>
                <Link href={`/products/${product.id}/edit`}>
                  <Edit2 className="mr-1.5 h-4 w-4" />
                  Edit Product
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

        {/* Product Summary */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Catalog Metadata</CardTitle>
              <StatusBadge status={product.status} />
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-500">Brand</p>
              <p className="font-medium text-slate-900">{product.brand ?? "—"}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Category</p>
              <p className="font-medium text-slate-900">{product.category ?? "—"}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">HSN Code</p>
              <p className="font-mono text-slate-900">{product.hsnCode ?? "—"}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">GST Rate</p>
              <p className="font-medium text-slate-900">
                {product.gstRate ? `${product.gstRate}%` : "—"}
              </p>
            </div>
            {product.description && (
              <div className="col-span-2 sm:col-span-4">
                <p className="text-xs text-slate-500">Description</p>
                <p className="text-slate-700">{product.description}</p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Variants List */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Variants & Stock ({product.variants.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {product.variants.length === 0 ? (
              <p className="text-sm text-slate-500">
                No variants registered yet. Add an internal SKU below.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2 pr-4">Internal SKU</th>
                      <th className="py-2 pr-4">Title</th>
                      <th className="py-2 pr-4">MRP</th>
                      <th className="py-2 pr-4">Active Cost</th>
                      <th className="py-2 pr-4">Sellable</th>
                      <th className="py-2 pr-4">Status</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {product.variants.map((variant) => {
                      const bal = balanceByVariantId.get(variant.id);
                      const costs = costHistoryByVariantId[variant.id] ?? [];
                      const latestCost = costs[0];
                      return (
                        <tr key={variant.id}>
                          <td className="py-3 pr-4 font-mono text-xs font-semibold text-slate-900">
                            {variant.internalSku}
                          </td>
                          <td className="py-3 pr-4 text-slate-700">
                            {variant.title ?? "—"}
                          </td>
                          <td className="py-3 pr-4 text-slate-800">
                            {variant.mrp ? `₹${variant.mrp}` : "—"}
                          </td>
                          <td className="py-3 pr-4 text-slate-800">
                            {latestCost
                              ? `${latestCost.currency} ${latestCost.costPrice}`
                              : "—"}
                          </td>
                          <td className="py-3 pr-4 text-slate-800">
                            {bal ? bal.sellableQty : 0}
                          </td>
                          <td className="py-3 pr-4">
                            <Badge
                              variant={variant.isActive ? "default" : "secondary"}
                            >
                              {variant.isActive ? "ACTIVE" : "INACTIVE"}
                            </Badge>
                          </td>
                          <td className="py-3">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={togglingVariantId === variant.id}
                              onClick={() => handleToggleVariantActive(variant)}
                            >
                              {togglingVariantId === variant.id
                                ? "Updating..."
                                : variant.isActive
                                  ? "Deactivate"
                                  : "Activate"}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Add Variant + Update Cost */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Add Variant</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleAddVariant} className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="newSku">Internal SKU *</Label>
                  <Input
                    id="newSku"
                    required
                    value={newSku}
                    onChange={(e) => setNewSku(e.target.value)}
                    placeholder="e.g. SKU-RED-L"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="newTitle">Variant Title</Label>
                  <Input
                    id="newTitle"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g. Red / Large"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="newMrp">MRP (INR)</Label>
                    <Input
                      id="newMrp"
                      type="number"
                      step="0.01"
                      min="0"
                      value={newMrp}
                      onChange={(e) => setNewMrp(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="newWeight">Weight (g)</Label>
                    <Input
                      id="newWeight"
                      type="number"
                      min="1"
                      value={newWeightGrams}
                      onChange={(e) => setNewWeightGrams(e.target.value)}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="newBarcode">Barcode</Label>
                  <Input
                    id="newBarcode"
                    value={newBarcode}
                    onChange={(e) => setNewBarcode(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  disabled={variantBusy || newSku.trim() === ""}
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  {variantBusy ? "Adding..." : "Add Variant"}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Record Variant Cost</CardTitle>
            </CardHeader>
            <CardContent>
              {product.variants.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Add at least one variant before recording cost history.
                </p>
              ) : (
                <form onSubmit={handleUpdateCost} className="space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="costVariant">Variant</Label>
                    <select
                      id="costVariant"
                      value={selectedCostVariantId}
                      onChange={(e) => setSelectedCostVariantId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-slate-200 bg-white px-3 py-1 text-sm"
                    >
                      {product.variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.internalSku}
                          {v.title ? ` (${v.title})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="costPrice">Cost Price (INR) *</Label>
                    <Input
                      id="costPrice"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={costPrice}
                      onChange={(e) => setCostPrice(e.target.value)}
                      placeholder="e.g. 320.00"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="costReason">Reason</Label>
                    <Input
                      id="costReason"
                      value={costReason}
                      onChange={(e) => setCostReason(e.target.value)}
                      placeholder="e.g. Supplier revision"
                    />
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={costBusy || costPrice.trim() === ""}
                  >
                    {costBusy ? "Saving..." : "Update Cost"}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
