"use client";

import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { StatCard } from "@/components/shared/StatCard";
import { EmptyState } from "@/components/shared/EmptyState";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SerializedDashboardSummary } from "@/lib/dashboard/serializers";
import {
  Store,
  ShoppingCart,
  Package,
  Layers,
  ArrowRight,
  Plus,
  RefreshCw,
  Truck,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";

interface DashboardOverviewClientProps {
  summary: SerializedDashboardSummary;
}

const CHANNEL_META: Record<
  "AMAZON" | "FLIPKART" | "MEESHO",
  {
    label: string;
    subtitle: string;
    href: string;
    badgeClass: string;
  }
> = {
  AMAZON: {
    label: "Amazon India",
    subtitle: "SP-API integration",
    href: "/integrations/amazon",
    badgeClass: "border-orange-200 bg-orange-50 text-orange-700",
  },
  FLIPKART: {
    label: "Flipkart",
    subtitle: "Seller API v3",
    href: "/integrations/flipkart",
    badgeClass: "border-blue-200 bg-blue-50 text-blue-700",
  },
  MEESHO: {
    label: "Meesho",
    subtitle: "Manual CSV / XLSX operations",
    href: "/integrations/meesho",
    badgeClass: "border-pink-200 bg-pink-50 text-pink-700",
  },
};

export default function DashboardOverviewClient({
  summary,
}: DashboardOverviewClientProps) {
  const currentDate = new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date());

  const totalFulfilmentCount =
    summary.fulfilment.pendingCount +
    summary.fulfilment.packedCount +
    summary.fulfilment.readyToDispatchCount +
    summary.fulfilment.inTransitCount +
    summary.fulfilment.deliveredCount +
    summary.fulfilment.rtoCount;

  const pipelineRows = [
    { label: "Pending / Packing", count: summary.fulfilment.pendingCount },
    { label: "Packed", count: summary.fulfilment.packedCount },
    { label: "Ready to Dispatch", count: summary.fulfilment.readyToDispatchCount },
    { label: "In Transit", count: summary.fulfilment.inTransitCount },
    { label: "Delivered", count: summary.fulfilment.deliveredCount },
    { label: "RTO", count: summary.fulfilment.rtoCount },
  ];

  const completedSteps = [
    summary.setupChecklist.hasConnectedMarketplace,
    summary.setupChecklist.hasCatalogProduct,
    summary.setupChecklist.hasInventoryStock,
  ].filter(Boolean).length;

  return (
    <AppShell>
      <div className="space-y-6">
        {/* Page Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Operations Overview
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              {currentDate} · Live workspace telemetry across catalog, inventory, orders, and channels
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <Button variant="outline" size="sm" asChild>
              <Link href="/integrations">
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                Manage Channels
              </Link>
            </Button>
            <Button size="sm" asChild>
              <Link href="/products/new">
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                Add Product
              </Link>
            </Button>
          </div>
        </div>

        {/* 4 Core KPIs */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            title="Connected Marketplaces"
            value={summary.marketplaces.connectedCount}
            description={
              summary.marketplaces.connectedCount === 0
                ? "No channels connected yet"
                : `${summary.marketplaces.totalCount} total configured account(s)`
            }
            icon={Store}
          />
          <StatCard
            title="Pending Orders"
            value={summary.orders.pendingActionCount}
            description={
              summary.orders.totalCount === 0
                ? "Orders appear after channel ingestion"
                : `${summary.orders.totalCount} total workspace orders`
            }
            icon={ShoppingCart}
          />
          <StatCard
            title="Catalog Products"
            value={summary.catalog.totalProducts}
            description={
              summary.catalog.totalProducts === 0
                ? "Create your master SKU catalog"
                : `${summary.catalog.activeProducts} active · ${summary.catalog.totalVariants} variants`
            }
            icon={Package}
          />
          <StatCard
            title="Sellable Inventory"
            value={summary.inventory.totalSellableQty}
            description={
              summary.inventory.balanceRowCount === 0
                ? "No opening stock recorded yet"
                : `${summary.inventory.totalOnHandQty} on hand · ${summary.inventory.totalReservedQty} reserved`
            }
            icon={Layers}
          />
        </div>

        {/* Inventory Alert Banner when low/out-of-stock or open shortages exist */}
        {(summary.inventory.lowStockCount > 0 ||
          summary.inventory.outOfStockCount > 0 ||
          summary.inventory.openShortageCount > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <span>
                Stock attention needed: {summary.inventory.lowStockCount} low-stock SKU(s),{" "}
                {summary.inventory.outOfStockCount} out-of-stock SKU(s),{" "}
                {summary.inventory.openShortageCount} open shortage(s).
              </span>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href="/inventory">Review Inventory</Link>
            </Button>
          </div>
        )}

        {/* Marketplace Channels Grid */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Marketplace Channels
              </h2>
              <p className="text-xs text-slate-500">
                Live channel account counts and operational readiness in this workspace
              </p>
            </div>
            <Link
              href="/integrations"
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              View all integrations
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
            {summary.marketplaces.channels.map((ch) => {
              const meta = CHANNEL_META[ch.channel];
              return (
                <div
                  key={ch.channel}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 p-4 transition-colors hover:border-slate-300"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <Badge variant="outline" className={meta.badgeClass}>
                        {meta.label}
                      </Badge>
                      <StatusBadge
                        status={ch.connectedAccounts > 0 ? "CONNECTED" : "DISCONNECTED"}
                      />
                    </div>
                    <p className="mt-3 text-xs text-slate-500">{meta.subtitle}</p>
                    <p className="mt-2 text-xs font-medium text-slate-700">
                      {ch.connectedAccounts} connected · {ch.totalAccounts} total account(s)
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-4 w-full"
                    asChild
                  >
                    <Link href={meta.href}>
                      {ch.connectedAccounts > 0 ? "Manage Channel" : "Open Channel"}
                    </Link>
                  </Button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bottom Operational Sections */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Recent Orders */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Recent Orders
                </h2>
                <p className="text-xs text-slate-500">
                  Latest ingested marketplace orders
                </p>
              </div>
              <Link
                href="/orders"
                className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                All orders
              </Link>
            </div>

            {summary.orders.recentOrders.length === 0 ? (
              <div className="mt-6">
                <EmptyState
                  icon={ShoppingCart}
                  title="No orders ingested yet"
                  description="Ingest or sync orders from a connected marketplace to see live order status and fulfilment queues."
                  action={
                    <Button variant="outline" size="sm" asChild>
                      <Link href="/integrations">Configure Integrations</Link>
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="mt-4 divide-y divide-slate-100">
                {summary.orders.recentOrders.map((order) => (
                  <div
                    key={order.id}
                    className="flex items-center justify-between py-3 text-sm"
                  >
                    <div>
                      <p className="font-mono text-xs font-semibold text-slate-900">
                        {order.externalOrderId}
                      </p>
                      <p className="text-xs text-slate-500">
                        {order.channel} · {order.paymentMethod}
                        {order.customerName ? ` · ${order.customerName}` : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-medium text-slate-900">
                        {order.currency} {order.totalAmount}
                      </p>
                      <StatusBadge status={order.orderStatus} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Fulfilment Pipeline */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Fulfilment Pipeline
                </h2>
                <p className="text-xs text-slate-500">
                  Shipment stage distribution across your workspace
                </p>
              </div>
              <Link
                href="/fulfilment"
                className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                Open queue
              </Link>
            </div>

            {totalFulfilmentCount === 0 ? (
              <div className="mt-6">
                <EmptyState
                  icon={Truck}
                  title="Fulfilment queue is empty"
                  description="Allocated and packed shipments will appear here as orders enter fulfilment."
                />
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {pipelineRows.map((row) => (
                  <div
                    key={row.label}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5"
                  >
                    <p className="text-xs text-slate-500">{row.label}</p>
                    <p className="mt-1 text-lg font-semibold text-slate-900">
                      {row.count}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Workspace Setup Checklist */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Workspace Setup Checklist
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {completedSteps} of 3 foundational milestones completed
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Link
              href="/integrations"
              className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 transition-colors hover:bg-slate-50"
            >
              <CheckCircle2
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  summary.setupChecklist.hasConnectedMarketplace
                    ? "text-emerald-600"
                    : "text-slate-300"
                }`}
              />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  1. Connect a marketplace
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {summary.setupChecklist.hasConnectedMarketplace
                    ? `${summary.marketplaces.connectedCount} channel account connected`
                    : "Configure Amazon, Flipkart, or Meesho"}
                </p>
              </div>
            </Link>
            <Link
              href="/products/new"
              className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 transition-colors hover:bg-slate-50"
            >
              <CheckCircle2
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  summary.setupChecklist.hasCatalogProduct
                    ? "text-emerald-600"
                    : "text-slate-300"
                }`}
              />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  2. Create master SKUs
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {summary.setupChecklist.hasCatalogProduct
                    ? `${summary.catalog.totalProducts} product(s), ${summary.catalog.totalVariants} variant(s)`
                    : "Add products, variants, HSN & GST rates"}
                </p>
              </div>
            </Link>
            <Link
              href="/inventory"
              className="flex items-start gap-3 rounded-lg border border-slate-200 p-3.5 transition-colors hover:bg-slate-50"
            >
              <CheckCircle2
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  summary.setupChecklist.hasInventoryStock
                    ? "text-emerald-600"
                    : "text-slate-300"
                }`}
              />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  3. Record opening stock
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {summary.setupChecklist.hasInventoryStock
                    ? `${summary.inventory.totalOnHandQty} units on hand across ${summary.inventory.balanceRowCount} SKU(s)`
                    : "Initialize warehouse & opening stock"}
                </p>
              </div>
            </Link>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
