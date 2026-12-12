"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  createProductAction,
  createProductVariantAction,
} from "@/actions/products";
import { ArrowLeft, Save, AlertCircle } from "lucide-react";

type ProductStatusChoice = "DRAFT" | "ACTIVE" | "INACTIVE" | "ARCHIVED";

export default function CreateProductClient() {
  const router = useRouter();

  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [hsnCode, setHsnCode] = useState("");
  const [gstRate, setGstRate] = useState("");
  const [status, setStatus] = useState<ProductStatusChoice>("ACTIVE");

  // Optional initial variant
  const [internalSku, setInternalSku] = useState("");
  const [variantTitle, setVariantTitle] = useState("");
  const [mrp, setMrp] = useState("");
  const [barcode, setBarcode] = useState("");
  const [weightGrams, setWeightGrams] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const productResult = await createProductAction({
        title: title.trim(),
        brand: brand.trim() || null,
        category: category.trim() || null,
        description: description.trim() || null,
        hsnCode: hsnCode.trim() || null,
        gstRate: gstRate.trim() || null,
        status,
      });

      if (!productResult.success || !productResult.data) {
        setErrorMessage(productResult.error ?? "Failed to create master product.");
        setIsSubmitting(false);
        return;
      }

      const productId = productResult.data.id;

      if (internalSku.trim() !== "") {
        const variantResult = await createProductVariantAction({
          productId,
          internalSku: internalSku.trim(),
          title: variantTitle.trim() || null,
          mrp: mrp.trim() || null,
          barcode: barcode.trim() || null,
          weightGrams: weightGrams.trim() !== "" ? Number(weightGrams) : null,
          isActive: true,
        });

        if (!variantResult.success) {
          setErrorMessage(
            `Product created, but initial variant failed: ${variantResult.error ?? "Unknown error"}`
          );
          setIsSubmitting(false);
          router.push(`/products/${productId}`);
          return;
        }
      }

      router.push(`/products/${productId}`);
      router.refresh();
    } catch {
      setErrorMessage("Unexpected error while creating product.");
      setIsSubmitting(false);
    }
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Add Master Product"
          description="Create a workspace master product and optionally register its first internal SKU."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href="/products">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back to Catalog
              </Link>
            </Button>
          }
        />

        <form onSubmit={handleSubmit} className="space-y-6">
          {errorMessage && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Product Details</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="title">Product Title *</Label>
                <Input
                  id="title"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Cotton Crew Neck T-Shirt"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="brand">Brand</Label>
                <Input
                  id="brand"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="e.g. Acme Essentials"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="category">Category</Label>
                <Input
                  id="category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="e.g. Apparel"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="hsnCode">HSN Code</Label>
                <Input
                  id="hsnCode"
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
                  placeholder="e.g. 61091000"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gstRate">GST Rate (%)</Label>
                <Input
                  id="gstRate"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={gstRate}
                  onChange={(e) => setGstRate(e.target.value)}
                  placeholder="e.g. 5 or 18"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="status">Status</Label>
                <Select
                  value={status}
                  onValueChange={(val) => setStatus(val as ProductStatusChoice)}
                >
                  <SelectTrigger id="status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ACTIVE">ACTIVE</SelectItem>
                    <SelectItem value="DRAFT">DRAFT</SelectItem>
                    <SelectItem value="INACTIVE">INACTIVE</SelectItem>
                    <SelectItem value="ARCHIVED">ARCHIVED</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="description">Description</Label>
                <Input
                  id="description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional internal catalog notes"
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Initial Variant (Optional)
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="internalSku">Internal SKU</Label>
                <Input
                  id="internalSku"
                  value={internalSku}
                  onChange={(e) => setInternalSku(e.target.value)}
                  placeholder="e.g. TSHIRT-BLK-M"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="variantTitle">Variant Title</Label>
                <Input
                  id="variantTitle"
                  value={variantTitle}
                  onChange={(e) => setVariantTitle(e.target.value)}
                  placeholder="e.g. Black / Medium"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mrp">MRP (INR)</Label>
                <Input
                  id="mrp"
                  type="number"
                  step="0.01"
                  min="0"
                  value={mrp}
                  onChange={(e) => setMrp(e.target.value)}
                  placeholder="e.g. 799.00"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="barcode">Barcode / EAN</Label>
                <Input
                  id="barcode"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  placeholder="Optional barcode"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="weightGrams">Weight (grams)</Label>
                <Input
                  id="weightGrams"
                  type="number"
                  min="1"
                  value={weightGrams}
                  onChange={(e) => setWeightGrams(e.target.value)}
                  placeholder="e.g. 250"
                />
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-3">
            <Button variant="outline" type="button" asChild>
              <Link href="/products">Cancel</Link>
            </Button>
            <Button type="submit" disabled={isSubmitting || title.trim() === ""}>
              <Save className="mr-1.5 h-4 w-4" />
              {isSubmitting ? "Saving..." : "Save Master Product"}
            </Button>
          </div>
        </form>
      </ContentContainer>
    </AppShell>
  );
}
