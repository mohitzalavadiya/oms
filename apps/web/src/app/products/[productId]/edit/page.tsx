"use client";

import Link from "next/link";
import { use } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ArrowLeft, Save } from "lucide-react";

interface EditProductPageProps {
  params: Promise<{ productId: string }>;
}

export default function EditProductPage({ params }: EditProductPageProps) {
  const { productId } = use(params);

  return (
    <AppShell>
      <ContentContainer className="space-y-6">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs">
            <Link href={`/products/${productId}`}>
              <ArrowLeft className="size-3.5 mr-1" />
              Back to Product
            </Link>
          </Button>
        </div>

        <PageHeader
          title={`Edit Product: ${productId}`}
          description="Update pricing, GST rates, dimensions, and channel SKU mappings."
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href={`/products/${productId}`}>Cancel</Link>
              </Button>
              <Button size="sm" disabled>
                <Save className="size-3.5 mr-1.5" />
                <span>Save Changes</span>
              </Button>
            </div>
          }
        />

        <form className="max-w-4xl space-y-6" onSubmit={(e) => e.preventDefault()}>
          <Card>
            <CardHeader>
              <CardTitle>Master Product Specifications</CardTitle>
              <CardDescription>
                Canonical catalog attributes synced across Amazon, Flipkart, and Meesho.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper label="Master SKU" required htmlFor="masterSku" helperText="Canonical SKU (immutable)">
                  <Input id="masterSku" value={productId} disabled className="font-mono uppercase bg-muted/30" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Product Title" required htmlFor="title">
                  <Input id="title" defaultValue="Women Pure Cotton Printed Kurti - Mustard" />
                </FormFieldWrapper>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FormFieldWrapper label="Maximum Retail Price (MRP ₹)" required htmlFor="mrp">
                  <Input id="mrp" type="number" defaultValue="1499.00" className="font-mono" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Selling Price (₹)" required htmlFor="sellingPrice">
                  <Input id="sellingPrice" type="number" defaultValue="899.00" className="font-mono" />
                </FormFieldWrapper>

                <FormFieldWrapper label="HSN Code" required htmlFor="hsnCode">
                  <Input id="hsnCode" defaultValue="5208" className="font-mono" />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="outline" size="sm" asChild>
              <Link href={`/products/${productId}`}>Cancel</Link>
            </Button>
            <Button size="sm" disabled>
              Update Product SKU
            </Button>
          </div>
        </form>
      </ContentContainer>
    </AppShell>
  );
}
