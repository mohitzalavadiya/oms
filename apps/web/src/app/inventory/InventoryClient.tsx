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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Layers,
  ArrowLeftRight,
  Download,
  AlertTriangle,
  Package,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";

interface InventoryRecord {
  id: string;
  sku: string;
  productTitle: string;
  binLocation: string;
  onHand: number;
  reserved: number;
  availableToSell: number;
  safetyBuffer: number;
  status: string;
}

export default function InventoryClient() {
  const [searchQuery, setSearchQuery] = useState("");
  const [channel, setChannel] = useState("all");
  const [stockFilter, setStockFilter] = useState("all");
  const [inventory] = useState<InventoryRecord[]>([]);

  const STOCK_TABS = [
    { value: "all", label: "All Stock Items", count: 0 },
    { value: "IN_STOCK", label: "Healthy Stock", count: 0 },
    { value: "LOW_STOCK", label: "Low Stock Warnings", count: 0 },
    { value: "OUT_OF_STOCK", label: "Out of Stock", count: 0 },
  ];

  const columns: DataTableColumn<InventoryRecord>[] = [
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
          <span className="text-[11px] text-muted-foreground block truncate max-w-xs">
            {item.productTitle}
          </span>
        </div>
      ),
    },
    {
      id: "binLocation",
      header: "Warehouse Bin",
      cell: (item) => (
        <span className="font-mono text-xs text-foreground bg-muted/60 px-1.5 py-0.5 rounded-sm border">
          {item.binLocation}
        </span>
      ),
    },
    {
      id: "onHand",
      header: "On-Hand Stock",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums text-foreground font-semibold">
          {item.onHand}
        </span>
      ),
    },
    {
      id: "reserved",
      header: "Reserved (Orders)",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums text-amber-800 font-medium">
          {item.reserved}
        </span>
      ),
    },
    {
      id: "availableToSell",
      header: "Available to Sell",
      align: "right",
      cell: (item) => (
        <span
          className={`font-mono tabular-nums font-semibold ${
            item.availableToSell === 0 ? "text-rose-800" : "text-emerald-800"
          }`}
        >
          {item.availableToSell}
        </span>
      ),
    },
    {
      id: "safetyBuffer",
      header: "Safety Buffer",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums text-muted-foreground text-xs">
          {item.safetyBuffer}
        </span>
      ),
    },
    {
      id: "status",
      header: "Stock Status",
      cell: (item) => <StatusBadge status={item.status} />,
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <PageHeader
          title="Inventory Ledger"
          description="Real-time multi-channel stock allocation, automated stockout prevention, and safety buffers."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Stock Engine Active
            </Badge>
          }
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                asChild
                className="h-8 text-xs border-border"
              >
                <Link href="/inventory/movements">
                  <ArrowLeftRight className="size-3.5 mr-1 text-muted-foreground" />
                  Stock Movement Log
                </Link>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs border-border cursor-pointer"
                disabled
              >
                <Download className="size-3.5 mr-1 text-muted-foreground" />
                Export CSV
              </Button>
            </div>
          }
        />

        {/* Operational Inventory Metrics (0 Fabricated Data) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard
            title="Physical Stock"
            value="0"
            change="Across warehouse bins"
            trend="neutral"
            icon={<Layers className="size-3.5" />}
            description="On-hand inventory units"
          />
          <StatCard
            title="Available to Sell"
            value="0"
            change="Pushed to channels"
            trend="neutral"
            icon={<CheckCircle2 className="size-3.5" />}
            description="Net sellable pool"
          />
          <StatCard
            title="Reserved in Orders"
            value="0"
            change="Pending dispatch"
            trend="neutral"
            icon={<Package className="size-3.5" />}
            description="Locked allocation"
          />
          <StatCard
            title="Stockout Depletions"
            value="0"
            change="Buffer warnings"
            trend="neutral"
            icon={<AlertTriangle className="size-3.5" />}
            description="Replenishment needed"
          />
        </div>

        {/* Search & Channel Selector */}
        <SearchFilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          placeholder="Search inventory by Master SKU, Title, or Warehouse Bin location..."
          channelValue={channel}
          onChannelChange={setChannel}
        />

        {/* Stock Filter Tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={stockFilter} onValueChange={setStockFilter} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {STOCK_TABS.map((tab) => (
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
          data={inventory}
          keyExtractor={(item) => item.id}
          emptyTitle="No inventory items found"
          emptyDescription="Stock balance is empty. Create master SKUs in the catalog or record inward stock movements to populate real-time inventory balances."
        />

        {/* Stock Protection Engine Architecture Card */}
        <Card className="rounded-2xl border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs">
          <CardContent className="p-0 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border/60 pb-2.5">
              <div className="flex items-center gap-2">
                <div className="size-6 rounded-sm bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <CheckCircle2 className="size-3.5" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">
                    Multi-Channel Stock Protection Architecture
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    Real-time stock deduction prevents overselling across Amazon, Flipkart, and Meesho
                  </p>
                </div>
              </div>
              <Link
                href="/inventory/movements"
                className="text-xs text-primary hover:underline font-medium inline-flex items-center gap-1"
              >
                View Stock Movements
                <ExternalLink className="size-3" />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs text-muted-foreground">
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Instant Order Lock</span>
                <span>When an order is confirmed on any marketplace, stock is immediately reserved.</span>
              </div>
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Safety Buffer Thresholds</span>
                <span>Configurable safety margins hold back stock to absorb latency during flash events.</span>
              </div>
              <div className="p-2.5 rounded-md bg-muted/30 border border-border/60">
                <span className="font-medium text-foreground block mb-0.5">Automated Return Restocking</span>
                <span>QC-approved customer returns automatically cycle back into available sellable pool.</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </ContentContainer>
    </AppShell>
  );
}
