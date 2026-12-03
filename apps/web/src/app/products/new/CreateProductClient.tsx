"use client";

import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft,
  Package,
  Receipt,
  Layers,
  Store,
  Save,
} from "lucide-react";

export default function CreateProductClient() {
  return (
    <AppShell>
      <ContentContainer className="space-y-6">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs">
            <Link href="/products">
              <ArrowLeft className="size-3.5 mr-1" />
              Back to Catalog
            </Link>
          </Button>
        </div>

        <PageHeader
          title="Create Master Product SKU"
          description="Define a centralized product identifier with tax rates, packaging dimensions, and multi-channel mappings."
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/products">Cancel</Link>
              </Button>
              <Button size="sm" disabled>
                <Save className="size-3.5 mr-1.5" />
                <span>Save Master SKU</span>
              </Button>
            </div>
          }
        />

        <form className="max-w-4xl space-y-6" onSubmit={(e) => e.preventDefault()}>
          {/* Section 1: Basic Product Information */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Package className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Product Identification</CardTitle>
                  <CardDescription>
                    Primary SKU and classification across all connected marketplaces.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper
                  label="Master SKU (Stock Keeping Unit)"
                  required
                  htmlFor="masterSku"
                  helperText="Unique uppercase identifier (e.g. SUT-COT-KURTI-M)"
                >
                  <Input id="masterSku" placeholder="e.g. SUT-COT-KURTI-M" className="font-mono uppercase" />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Product Title / Name"
                  required
                  htmlFor="title"
                  helperText="Default display title for packing slips and invoices"
                >
                  <Input id="title" placeholder="e.g. Women Pure Cotton Printed Kurti - Mustard" />
                </FormFieldWrapper>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FormFieldWrapper label="Brand Name" htmlFor="brand">
                  <Input id="brand" placeholder="e.g. Surat Fabrics" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Product Category" htmlFor="category">
                  <Select defaultValue="apparel">
                    <SelectTrigger id="category">
                      <SelectValue placeholder="Select Category" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="apparel">Textiles & Apparel</SelectItem>
                      <SelectItem value="footwear">Footwear & Accessories</SelectItem>
                      <SelectItem value="electronics">Consumer Electronics</SelectItem>
                      <SelectItem value="home">Home & Kitchen</SelectItem>
                    </SelectContent>
                  </Select>
                </FormFieldWrapper>

                <FormFieldWrapper label="Barcode / EAN / UPC" htmlFor="barcode" helperText="13-digit GS1 barcode for scanning">
                  <Input id="barcode" placeholder="e.g. 8901234567890" className="font-mono" />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Section 2: Pricing & GST Taxation */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Receipt className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Pricing & Indian GST Compliance</CardTitle>
                  <CardDescription>
                    HSN tax code classification and baseline selling rates.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FormFieldWrapper label="Maximum Retail Price (MRP ₹)" required htmlFor="mrp">
                  <Input id="mrp" type="number" placeholder="1499.00" className="font-mono" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Default Selling Price (₹)" required htmlFor="sellingPrice">
                  <Input id="sellingPrice" type="number" placeholder="899.00" className="font-mono" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Cost Price / Landed Cost (₹)" htmlFor="costPrice" helperText="Used for profit calculations">
                  <Input id="costPrice" type="number" placeholder="450.00" className="font-mono" />
                </FormFieldWrapper>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper label="HSN Code (Harmonized System)" required htmlFor="hsnCode" helperText="e.g. 5208 for cotton textiles">
                  <Input id="hsnCode" placeholder="5208" className="font-mono" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Applicable GST Slab" required htmlFor="gstRate">
                  <Select defaultValue="5">
                    <SelectTrigger id="gstRate">
                      <SelectValue placeholder="Select GST Rate" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">0% (Nil Rated / Exempted)</SelectItem>
                      <SelectItem value="5">5% (Standard Apparel & Textiles)</SelectItem>
                      <SelectItem value="12">12% (Processed Goods & Footwear)</SelectItem>
                      <SelectItem value="18">18% (Standard Rate & Electronics)</SelectItem>
                      <SelectItem value="28">28% (Luxury & Specialized)</SelectItem>
                    </SelectContent>
                  </Select>
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Section 3: Inventory & Packaging Logistics */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Layers className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Inventory & Packaging Logistics</CardTitle>
                  <CardDescription>
                    Dimensions and weight utilized for courier dead weight and volumetric shipping fees.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper label="Initial Stock Quantity" htmlFor="initialStock" helperText="Starting units in warehouse">
                  <Input id="initialStock" type="number" placeholder="50" className="font-mono" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Low Stock Warning Threshold" htmlFor="lowStockThreshold" helperText="Triggers replenishing alert">
                  <Input id="lowStockThreshold" type="number" placeholder="10" className="font-mono" />
                </FormFieldWrapper>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <FormFieldWrapper label="Gross Weight (Grams)" htmlFor="weight">
                  <Input id="weight" type="number" placeholder="350" className="font-mono" />
                </FormFieldWrapper>
                <FormFieldWrapper label="Length (cm)" htmlFor="length">
                  <Input id="length" type="number" placeholder="25" className="font-mono" />
                </FormFieldWrapper>
                <FormFieldWrapper label="Width (cm)" htmlFor="width">
                  <Input id="width" type="number" placeholder="20" className="font-mono" />
                </FormFieldWrapper>
                <FormFieldWrapper label="Height (cm)" htmlFor="height">
                  <Input id="height" type="number" placeholder="3" className="font-mono" />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Section 4: Initial Marketplace Channel Mapping */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Store className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Marketplace Channel SKU Mappings (Optional)</CardTitle>
                  <CardDescription>
                    Associate channel-specific codes for Amazon (ASIN), Flipkart (FSN), and Meesho.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FormFieldWrapper label="Amazon ASIN / Seller SKU" htmlFor="amazonSku">
                  <Input id="amazonSku" placeholder="B08XYZ1234" className="font-mono uppercase" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Flipkart FSN / Seller SKU" htmlFor="flipkartSku">
                  <Input id="flipkartSku" placeholder="FSNABC1234567890" className="font-mono uppercase" />
                </FormFieldWrapper>

                <FormFieldWrapper label="Meesho Product ID / SKU" htmlFor="meeshoSku">
                  <Input id="meeshoSku" placeholder="s-12345678" className="font-mono" />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Action Bar */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="outline" size="sm" asChild>
              <Link href="/products">Cancel</Link>
            </Button>
            <Button size="sm" disabled>
              Save Product SKU
            </Button>
          </div>
        </form>
      </ContentContainer>
    </AppShell>
  );
}
