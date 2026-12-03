"use client";

import { useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowLeft,
  Download,
} from "lucide-react";

interface StockMovementRecord {
  id: string;
  timestamp: string;
  sku: string;
  productTitle: string;
  movementType:
    | "OPENING_STOCK"
    | "STOCK_RECEIPT"
    | "MANUAL_ADJUSTMENT"
    | "ORDER_RESERVE"
    | "RESERVATION_RELEASE"
    | "SHIPMENT_DISPATCH"
    | "DISPATCH_REVERSAL"
    | "RETURN_RESTOCK"
    | "RETURN_DAMAGED"
    | "RETURN_INSPECTION_REVERSAL"
    | "DAMAGE_CORRECTION"
    | "DAMAGE_WRITEOFF"
    | "SAFETY_STOCK_ADJUSTMENT";
  quantityChange: number;
  balanceAfter: number;
  referenceId: string;
  actor: string;
}

export default function StockMovementsClient() {
  const [searchQuery, setSearchQuery] = useState("");
  const [movementType, setMovementType] = useState("all");
  const [movements] = useState<StockMovementRecord[]>([]);

  const MOVEMENT_TYPES = [
    { value: "all", label: "All Movements", count: 0 },
    { value: "STOCK_RECEIPT", label: "Stock Receipts", count: 0 },
    { value: "ORDER_RESERVE", label: "Order Reserves", count: 0 },
    { value: "SHIPMENT_DISPATCH", label: "Shipment Dispatches", count: 0 },
    { value: "RETURN_RESTOCK", label: "Return Restocks", count: 0 },
    { value: "MANUAL_ADJUSTMENT", label: "Manual Adjustments", count: 0 },
  ];

  const columns: DataTableColumn<StockMovementRecord>[] = [
    {
      id: "timestamp",
      header: "Timestamp",
      cell: (item) => (
        <span className="font-mono text-xs text-muted-foreground whitespace-nowrap">
          {item.timestamp}
        </span>
      ),
    },
    {
      id: "sku",
      header: "Master SKU",
      cell: (item) => (
        <div>
          <span className="font-mono text-xs font-semibold text-foreground block">
            {item.sku}
          </span>
          <span className="text-[11px] text-muted-foreground block truncate max-w-xs">
            {item.productTitle}
          </span>
        </div>
      ),
    },
    {
      id: "movementType",
      header: "Type",
      cell: (item) => {
        const typeStyles: Record<string, string> = {
          OPENING_STOCK: "bg-emerald-50 text-emerald-800 border-emerald-200",
          STOCK_RECEIPT: "bg-emerald-50 text-emerald-800 border-emerald-200",
          ORDER_RESERVE: "bg-indigo-50 text-indigo-800 border-indigo-200",
          RESERVATION_RELEASE: "bg-slate-100 text-slate-700 border-slate-200",
          SHIPMENT_DISPATCH: "bg-blue-50 text-blue-800 border-blue-200",
          DISPATCH_REVERSAL: "bg-amber-50 text-amber-800 border-amber-200",
          RETURN_RESTOCK: "bg-purple-50 text-purple-800 border-purple-200",
          RETURN_DAMAGED: "bg-rose-50 text-rose-800 border-rose-200",
          RETURN_INSPECTION_REVERSAL: "bg-amber-50 text-amber-800 border-amber-200",
          DAMAGE_CORRECTION: "bg-amber-50 text-amber-800 border-amber-200",
          DAMAGE_WRITEOFF: "bg-rose-50 text-rose-800 border-rose-200",
          MANUAL_ADJUSTMENT: "bg-amber-50 text-amber-800 border-amber-200",
          SAFETY_STOCK_ADJUSTMENT: "bg-slate-100 text-slate-700 border-slate-200",
        };
        const badgeStyle = typeStyles[item.movementType] || "bg-slate-100 text-slate-700 border-slate-200";
        return (
          <Badge variant="outline" className={`text-[10px] font-mono ${badgeStyle}`}>
            {item.movementType}
          </Badge>
        );
      },
    },
    {
      id: "quantityChange",
      header: "Delta",
      align: "right",
      cell: (item) => (
        <span
          className={`font-mono tabular-nums font-semibold ${
            item.quantityChange > 0 ? "text-emerald-800" : "text-rose-800"
          }`}
        >
          {item.quantityChange > 0 ? `+${item.quantityChange}` : item.quantityChange}
        </span>
      ),
    },
    {
      id: "balanceAfter",
      header: "Balance After",
      align: "right",
      cell: (item) => (
        <span className="font-mono tabular-nums text-foreground font-semibold">
          {item.balanceAfter}
        </span>
      ),
    },
    {
      id: "referenceId",
      header: "Reference",
      cell: (item) => (
        <span className="font-mono text-xs text-primary">
          {item.referenceId}
        </span>
      ),
    },
    {
      id: "actor",
      header: "Initiator",
      cell: (item) => (
        <span className="text-xs text-muted-foreground">
          {item.actor}
        </span>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer className="space-y-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs rounded-md">
            <Link href="/inventory">
              <ArrowLeft className="size-3.5 mr-1" />
              Back to Inventory Overview
            </Link>
          </Button>
        </div>

        <PageHeader
          title="Stock Movement Ledger"
          description="Immutable chronological record of inventory adjustments, order allocations, and return restocks."
          badge={
            <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">
              Immutable Ledger Active
            </Badge>
          }
          actions={
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs border-border cursor-pointer"
              disabled
            >
              <Download className="size-3.5 mr-1 text-muted-foreground" />
              Export Movement CSV
            </Button>
          }
        />

        {/* Search & Filter Toolbar */}
        <SearchFilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          placeholder="Filter movements by Master SKU, Reference ID (Order # / Return #), or User..."
        />

        {/* Movement Type Tabs */}
        <div className="overflow-x-auto pb-0.5">
          <Tabs value={movementType} onValueChange={setMovementType} className="w-full">
            <TabsList className="bg-muted/60 p-0.5 rounded-md h-auto flex flex-wrap gap-0.5 border border-border">
              {MOVEMENT_TYPES.map((tab) => (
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
          data={movements}
          keyExtractor={(item) => item.id}
          emptyTitle="No stock movements recorded"
          emptyDescription="Every inventory delta is recorded in this audit ledger with actor ID, timestamp, and before/after stock balance. Inbound orders, outbounds, and inspected returns will populate here."
        />
      </ContentContainer>
    </AppShell>
  );
}
