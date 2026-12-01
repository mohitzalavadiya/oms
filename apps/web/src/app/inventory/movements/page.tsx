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
  movementType: "INBOUND" | "DISPATCH" | "RETURN_RESTOCK" | "ADJUSTMENT";
  quantityChange: number;
  balanceAfter: number;
  referenceId: string;
  actor: string;
}

export default function StockMovementsPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const [movementType, setMovementType] = useState("all");
  const [movements] = useState<StockMovementRecord[]>([]);

  const MOVEMENT_TYPES = [
    { value: "all", label: "All Movements", count: 0 },
    { value: "dispatch", label: "Order Dispatches", count: 0 },
    { value: "return", label: "Return Restocks", count: 0 },
    { value: "adjustment", label: "Manual Adjustments", count: 0 },
    { value: "reconciliation", label: "Physical Audits", count: 0 },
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
        const typeStyles = {
          INBOUND: "bg-emerald-50 text-emerald-800 border-emerald-200",
          DISPATCH: "bg-blue-50 text-blue-800 border-blue-200",
          RETURN_RESTOCK: "bg-purple-50 text-purple-800 border-purple-200",
          ADJUSTMENT: "bg-amber-50 text-amber-800 border-amber-200",
        }[item.movementType];
        return (
          <Badge variant="outline" className={`text-[10px] font-mono ${typeStyles}`}>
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
