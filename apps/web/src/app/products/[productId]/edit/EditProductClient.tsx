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
import { updateProductAction } from "@/actions/products";
import type { SerializedProductWithVariants } from "@/lib/catalog/serializers";
import { AlertCircle, ArrowLeft, Save } from "lucide-react";

type ProductStatusChoice = "DRAFT" | "ACTIVE" | "INACTIVE" | "ARCHIVED";

interface EditProductClientProps {
  product: SerializedProductWithVariants;
}

export default function EditProductClient({ product }: EditProductClientProps) {
  const router = useRouter();

  const [title, setTitle] = useState(product.title);
  const [brand, setBrand] = useState(product.brand ?? "");
  const [category, setCategory] = useState(product.category ?? "");
  const [description, setDescription] = useState(product.description ?? "");
  const [hsnCode, setHsnCode] = useState(product.hsnCode ?? "");
  const [gstRate, setGstRate] = useState(product.gstRate ?? "");
  const [status, setStatus] = useState<ProductStatusChoice>(product.status);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const result = await updateProductAction({
        productId: product.id,
        title: title.trim(),
        brand: brand.trim() || null,
        category: category.trim() || null,
        description: description.trim() || null,
        hsnCode: hsnCode.trim() || null,
        gstRate: gstRate.trim() || null,
        status,
      });

      if (!result.success) {
        setErrorMessage(result.error ?? "Failed to update product.");
        setIsSubmitting(false);
        return;
      }

      router.push(`/products/${product.id}`);
      router.refresh();
    } catch {
      setErrorMessage("Unexpected error while updating product.");
      setIsSubmitting(false);
    }
  }

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title={`Edit ${product.title}`}
          description="Update master product metadata, HSN/GST tax settings, and lifecycle status."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href={`/products/${product.id}`}>
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back to Product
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
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="brand">Brand</Label>
                <Input
                  id="brand"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="category">Category</Label>
                <Input
                  id="category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="hsnCode">HSN Code</Label>
                <Input
                  id="hsnCode"
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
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
                />
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-3">
            <Button variant="outline" type="button" asChild>
              <Link href={`/products/${product.id}`}>Cancel</Link>
            </Button>
            <Button type="submit" disabled={isSubmitting || title.trim() === ""}>
              <Save className="mr-1.5 h-4 w-4" />
              {isSubmitting ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </form>
      </ContentContainer>
    </AppShell>
  );
}
