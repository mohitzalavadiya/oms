"use client";

import { useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import {
  Package,
  Plus,
  Download,
  Layers,
  Store,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";

interface ProductRecord {
  id: string;
  sku: string;
  title: string;
  category: string;
  hsnCode: string;
  gstRate: number;
  mrp: number;
  sellingPrice: number;
  availableStock: number;
  connectedChannels: string[];
  status: string;
}

export default function ProductsClient() {
  const [searchQuery, setSearchQuery] = useState("");
  const [channel, setChannel] = useState("all");
  const [categoryTab, setCategoryTab] = useState("all");
  const [products] = useState<ProductRecord[]>([]);

  const CATEGORIES = [
    { value: "all", label: "All Categories", count: 0 },
    { value: "apparel", label: "Textiles & Apparel", count: 0 },
    { value: "footwear", label: "Footwear & Accessories", count: 0 },
    { value: "electronics", label: "Consumer Electronics", count: 0 },
    { value: "home", label: "Home & Kitchen", count: 0 },
  ];

  const columns: DataTableColumn<ProductRecord>[] = [
    {
      id: "sku",
      header: "Master SKU",
      cell: (item) => (
        <div>
          <Link
            href={`/products/${item.id}`}
            className="font-mono text-xs font-semibold text-primary hover:underline"
          >
            {item.sku}
          </Link>
          <span className="text-[10px] text-muted-foreground block font-mono">
            HSN: {item.hsnCode} ({item.gstRate}% GST)
          </span>
        </div>
      ),
    },
    {
      id: "title",
      header: "Product Title & Category",
      cell: (item) => (
        <div>
          <span className="font-medium text-foreground block">{item.title}</span>
          <span className="text-[11px] text-muted-foreground block">{item.category}</span>
        </div>
      ),
    },
    {
      id: "sellingPrice",
      header: "Selling Price",
      align: "right",
      cell: (item) => (
        <div className="text-right">
          <span className="font-mono tabular-nums font-semibold text-foreground">
            ₹{item.sellingPrice.toLocaleString("en-IN")}
          </span>
          <span className="text-[10px] text-muted-foreground block line-through">
            MRP ₹{item.mrp.toLocaleString("en-IN")}
          </span>
        </div>
      ),
    },
    {
      id: "availableStock",
      header: "Stock Balance",
      align: "right",
      cell: (item) => (
        <span
          className={`font-mono tabular-nums font-semibold ${
            item.availableStock <= 5 ? "text-amber-800" : "text-foreground"
          }`}
        >
          {item.availableStock} units
        </span>
      ),
    },
    {
      id: "connectedChannels",
      header: "Channels",
      cell: (item) => (
        <div className="flex items-center gap-1">
          {item.connectedChannels.map((ch) => (
            <Badge key={ch} variant="outline" className="text-[10px] uppercase font-mono px-1">
              {ch}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (item) => <StatusBadge status={item.status} />,
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <PageHeader
          title="Products Catalog"
          description="Centralized master product repository with cross-marketplace SKU mapping and HSN tax classifications."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Master Catalog Active
            </Badge>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs border-border cursor-pointer"
                disabled
              >
                <Download className="size-3.5 mr-1 text-muted-foreground" />
                Export CSV
              </Button>
              <Button
                size="sm"
                asChild
                className="bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs font-medium gap-1.5 shadow-xs"
              >
                <Link href="/products/new">
                  <Plus className="size-3.5" />
                  <span>Create Master SKU</span>
                </Link>
              </Button>
            </div>
          }
        />

        {/* Operational Product Metrics (0 Fabricated Data) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard
            title="Total SKUs"
            value="0"
            change="Active items"
            trend="neutral"
            icon={<Package className="size-3.5" />}
            description="Master catalog items"
          />
          <StatCard
            title="Channel Mappings"
            value="0"
            change="Amazon, Flipkart, Meesho"
            trend="neutral"
            icon={<Store className="size-3.5" />}
            description="Linked marketplace listings"
          />
          <StatCard
            title="Available Inventory"
            value="0"
            change="Units across warehouses"
            trend="neutral"
            icon={<Layers className="size-3.5" />}
            description="Sellable stock buffer"
          />
          <StatCard
            title="Depletion Alerts"
            value="0"
            change="Reorder threshold"
            trend="neutral"
            icon={<AlertTriangle className="size-3.5" />}
            description="Low stock alerts"
          />
        </div>

        {/* Search, Filter & Channel Selector */}
        <SearchFilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          placeholder="Search by Master SKU, Product Title, Barcode / EAN, or HSN Code..."
          channelValue={channel}
          onChannelChange={setChannel}
        />

        {/* Category Tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={categoryTab} onValueChange={setCategoryTab} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {CATEGORIES.map((tab) => (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="rounded-sm text-xs py-1 px-2.5 font-medium"
                >
                  <span>{tab.label}</span>
                  <span className="ml-1 text-[10px] text-muted-foreground font-mono">
                    ({tab.count})
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        {/* Operational DataTable */}
        <DataTable
          columns={columns}
          data={products}
          keyExtractor={(item) => item.id}
          emptyTitle="No products found"
          emptyDescription="Your catalog is ready for master SKUs. Create your first product or connect your marketplace seller channels in Integrations to import listings."
        />

        {/* Catalog Mapping Architecture Card */}
        <Card className="rounded-2xl border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs">
          <CardContent className="p-0 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border/60 pb-2.5">
              <div className="flex items-center gap-2">
                <div className="size-6 rounded-sm bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <CheckCircle2 className="size-3.5" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">
                    Master SKU Cross-Channel Mapping Architecture
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    One physical SKU maps to Amazon ASIN, Flipkart FSN, and Meesho Product ID
                  </p>
                </div>
              </div>
              <Link
                href="/products/new"
                className="text-xs text-primary hover:underline font-medium inline-flex items-center gap-1"
              >
                Create Product
                <ExternalLink className="size-3" />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs text-muted-foreground">
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">HSN & GST Directory</span>
                <span>Configurable tax slab assignments for apparel (5%/12%) and multi-category goods.</span>
              </div>
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Centralized Price Control</span>
                <span>Push simultaneous price adjustments to Amazon, Flipkart, and Meesho from one docket.</span>
              </div>
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Barcode / EAN Support</span>
                <span>Store GS1 barcodes for handheld scanner batch fulfillment and manifest checks.</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </ContentContainer>
    </AppShell>
  );
}
