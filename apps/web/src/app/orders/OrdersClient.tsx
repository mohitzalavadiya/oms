"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { SearchFilterBar } from "@/components/shared/SearchFilterBar";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SerializedOrderSummary } from "@/lib/orders/serializers";
import { AlertTriangle, CheckCircle2, Clock, ShoppingCart, Upload } from "lucide-react";

interface OrdersClientProps {
  orders: SerializedOrderSummary[];
}

type OrderStatusTab = "ALL" | "PENDING" | "CANCELLED";

export default function OrdersClient({ orders }: OrdersClientProps) {
  const [statusTab, setStatusTab] = useState<OrderStatusTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusTab !== "ALL" && o.orderStatus !== statusTab) {
        return false;
      }
      if (!q) return true;
      return (
        o.externalOrderId.toLowerCase().includes(q) ||
        o.channel.toLowerCase().includes(q) ||
        (o.customerName ?? "").toLowerCase().includes(q)
      );
    });
  }, [orders, statusTab, searchQuery]);

  const pendingCount = orders.filter((o) => o.orderStatus === "PENDING").length;
  const cancelledCount = orders.filter((o) => o.orderStatus === "CANCELLED").length;
  const unmappedCount = orders.filter((o) => o.unmappedSkuCount > 0).length;

  const columns: DataTableColumn<SerializedOrderSummary>[] = [
    {
      id: "externalOrderId",
      header: "Order ID",
      cell: (row) => (
        <div>
          <Link
            href={`/orders/${row.id}`}
            className="font-mono text-xs font-semibold text-slate-900 hover:text-indigo-600 hover:underline"
          >
            {row.externalOrderId}
          </Link>
          <p className="text-xs text-slate-500">
            {new Date(row.orderedAt).toLocaleString("en-IN", {
              timeZone: "Asia/Kolkata",
            })}
          </p>
        </div>
      ),
    },
    {
      id: "channel",
      header: "Channel",
      cell: (row) => <Badge variant="outline">{row.channel}</Badge>,
    },
    {
      id: "customer",
      header: "Customer",
      cell: (row) => (
        <span className="text-xs text-slate-700">{row.customerName ?? "—"}</span>
      ),
    },
    {
      id: "items",
      header: "Items / Qty",
      cell: (row) => (
        <div className="text-xs">
          <span className="font-medium text-slate-900">
            {row.itemCount} line(s) · {row.totalQty} qty
          </span>
          {row.unmappedSkuCount > 0 && (
            <p className="text-amber-700">{row.unmappedSkuCount} unmapped SKU(s)</p>
          )}
        </div>
      ),
    },
    {
      id: "payment",
      header: "Payment",
      cell: (row) => (
        <div className="text-xs">
          <span className="font-medium">{row.paymentMethod}</span>
          {row.paymentMethod === "COD" && (
            <p className="text-slate-500">{row.codCollectionStatus}</p>
          )}
        </div>
      ),
    },
    {
      id: "totalAmount",
      header: "Total",
      cell: (row) => (
        <span className="font-medium text-slate-900">
          {row.currency} {row.totalAmount}
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => <StatusBadge status={row.orderStatus} />,
    },
    {
      id: "action",
      header: "Action",
      cell: (row) => (
        <Button variant="outline" size="sm" asChild>
          <Link href={`/orders/${row.id}`}>Manage</Link>
        </Button>
      ),
    },
  ];

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Workspace Orders"
          description="Inspect ingested orders, map SKUs, reserve inventory, manage COD collection, and create shipments."
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href="/integrations/meesho">
                <Upload className="mr-1.5 h-4 w-4" />
                Meesho CSV Import
              </Link>
            </Button>
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            title="Total Orders"
            value={orders.length}
            description="Ingested in workspace"
            icon={ShoppingCart}
          />
          <StatCard
            title="Pending Orders"
            value={pendingCount}
            description="Active fulfilment queue"
            icon={Clock}
          />
          <StatCard
            title="Cancelled Orders"
            value={cancelledCount}
            description="Closed / cancelled"
            icon={CheckCircle2}
          />
          <StatCard
            title="Unmapped SKU Orders"
            value={unmappedCount}
            description="Require SKU mapping before reservation"
            icon={AlertTriangle}
          />
        </div>

        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Tabs
              value={statusTab}
              onValueChange={(val) => setStatusTab(val as OrderStatusTab)}
            >
              <TabsList>
                <TabsTrigger value="ALL">All ({orders.length})</TabsTrigger>
                <TabsTrigger value="PENDING">Pending ({pendingCount})</TabsTrigger>
                <TabsTrigger value="CANCELLED">
                  Cancelled ({cancelledCount})
                </TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="w-full sm:w-72">
              <SearchFilterBar
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search order ID, channel, customer..."
              />
            </div>
          </div>

          {filteredOrders.length === 0 ? (
            <EmptyState
              icon={ShoppingCart}
              title={
                orders.length === 0
                  ? "No orders in your workspace yet"
                  : "No matching orders"
              }
              description={
                orders.length === 0
                  ? "Import orders via Meesho manual CSV import to begin mapping SKUs, reserving inventory, and creating shipments."
                  : "Try adjusting your status filter or search query."
              }
              action={
                orders.length === 0 ? (
                  <Button size="sm" asChild>
                    <Link href="/integrations/meesho">Open Meesho CSV Import</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              columns={columns}
              data={filteredOrders}
              keyExtractor={(row) => row.id}
            />
          )}
        </div>
      </ContentContainer>
    </AppShell>
  );
}
