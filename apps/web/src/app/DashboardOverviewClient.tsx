"use client";

import Link from "next/link";
import { AppShell } from "@/components/layout/AppShell";
import { StatCard } from "@/components/shared/StatCard";
import { EmptyState } from "@/components/shared/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
} from "lucide-react";

export default function DashboardOverviewClient() {
  const currentDate = new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date());

  return (
    <AppShell>
      <div className="space-y-6">
        {/* Top Executive Command Center Hero Banner from ssssyber */}
        <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 shadow-xs">
          <div className="absolute top-0 right-0 w-96 h-full bg-gradient-to-l from-indigo-50/70 via-indigo-50/20 to-transparent pointer-events-none" />
          <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  Executive Command Center
                </span>
                <span className="text-xs text-slate-400">•</span>
                <span className="text-xs text-slate-500 font-medium">
                  {currentDate}
                </span>
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight mt-1.5">
                Operations Overview
              </h1>
              <p className="text-xs text-slate-500 mt-1 max-w-xl">
                Centralized multi-marketplace operations, real-time inventory protection, and order velocity across sales channels.
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <Button
                variant="outline"
                size="sm"
                asChild
                className="rounded-xl h-9 text-xs border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold shadow-2xs gap-1.5"
              >
                <Link href="/integrations">
                  <RefreshCw className="size-3.5 text-slate-500" />
                  <span>Sync Channels</span>
                </Link>
              </Button>
              <Button
                size="sm"
                asChild
                className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl h-9 text-xs font-semibold gap-1.5 shadow-xs"
              >
                <Link href="/products/new">
                  <Plus className="size-3.5" />
                  <span>Add Product</span>
                </Link>
              </Button>
            </div>
          </div>
        </div>

        {/* Section 1: Executive KPI Metrics Grid */}
        <div className="space-y-3">
          <div className="flex items-center gap-2 px-1">
            <span className="h-2 w-2 rounded-full bg-indigo-600" />
            <h2 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Executive Performance &amp; Operational Priorities
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Connected Marketplaces"
              value="0 / 3"
              change="Setup Ready"
              trend="up"
              icon={<Store className="size-4" />}
              description="Amazon, Flipkart, Meesho"
            />
            <StatCard
              title="Pending Orders"
              value="0"
              change="0 dispatch"
              trend="neutral"
              icon={<ShoppingCart className="size-4" />}
              description="Across all sales channels"
            />
            <StatCard
              title="Catalog Products"
              value="0"
              change="0 active SKUs"
              trend="neutral"
              icon={<Package className="size-4" />}
              description="Unified master SKU catalog"
            />
            <StatCard
              title="Inventory in Stock"
              value="0 Units"
              change="Inventory Overview"
              trend="neutral"
              icon={<Layers className="size-4" />}
              description="Inventory metrics overview"
            />
          </div>
        </div>

        {/* Section 2: Marketplace Onboarding Grid */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                Marketplace Integrations
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Connect your verified seller credentials to automate multi-channel orders, catalog, and settlements.
              </p>
            </div>
            <Badge variant="outline" className="text-[10px] font-semibold bg-indigo-50 text-indigo-700 border-indigo-200/80 rounded-full">
              Initial Scope: 3 Marketplaces
            </Badge>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Amazon */}
            <div className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/50 flex flex-col justify-between space-y-4 hover:border-indigo-300 transition-colors">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-slate-900">Amazon India</span>
                  <Badge variant="outline" className="text-[10px] text-slate-600 border-slate-200 bg-white font-mono">
                    SP-API
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Direct integration via Amazon Selling Partner API. Auto-fetch orders, update inventory quantities, and process settlements.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                asChild
                className="w-full text-xs rounded-xl h-8.5 font-semibold border-slate-200 bg-white hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition-colors shadow-2xs"
              >
                <Link href="/integrations/amazon">
                  <span>Configure Amazon</span>
                  <ArrowRight className="size-3 ml-1" />
                </Link>
              </Button>
            </div>

            {/* Flipkart */}
            <div className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/50 flex flex-col justify-between space-y-4 hover:border-indigo-300 transition-colors">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-slate-900">Flipkart</span>
                  <Badge variant="outline" className="text-[10px] text-slate-600 border-slate-200 bg-white font-mono">
                    Seller API
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Automated order ingest, packing slip generation, Smart/Regular fulfillment synchronization, and return reconciliation.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                asChild
                className="w-full text-xs rounded-xl h-8.5 font-semibold border-slate-200 bg-white hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition-colors shadow-2xs"
              >
                <Link href="/integrations/flipkart">
                  <span>Configure Flipkart</span>
                  <ArrowRight className="size-3 ml-1" />
                </Link>
              </Button>
            </div>

            {/* Meesho */}
            <div className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/50 flex flex-col justify-between space-y-4 hover:border-indigo-300 transition-colors">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-slate-900">Meesho</span>
                  <Badge variant="outline" className="text-[10px] text-slate-600 border-slate-200 bg-white font-mono">
                    Phase 3 Scope
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Meesho integration is planned for a future development phase. Official technical integration availability is pending confirmation.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                asChild
                className="w-full text-xs rounded-xl h-8.5 font-semibold border-slate-200 bg-white hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition-colors shadow-2xs"
              >
                <Link href="/integrations/meesho">
                  <span>View Details</span>
                  <ArrowRight className="size-3 ml-1" />
                </Link>
              </Button>
            </div>
          </div>
        </div>

        {/* Section 3: Operational Pipeline & Activity */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Recent Orders Empty State */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="size-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <ShoppingCart className="size-3.5" />
                </div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900">
                  Recent Orders
                </h3>
              </div>
              <Button variant="ghost" size="sm" asChild className="text-xs h-7 px-2 text-indigo-600 hover:text-indigo-800">
                <Link href="/orders">View All</Link>
              </Button>
            </div>
            <EmptyState
              icon={<ShoppingCart className="size-8" />}
              title="No orders received yet"
              description="Once your marketplace accounts are connected, customer orders across Amazon, Flipkart, and Meesho will sync automatically here."
              action={
                <Button size="sm" asChild className="rounded-xl text-xs bg-indigo-600 hover:bg-indigo-700 text-white font-semibold">
                  <Link href="/integrations">Connect Marketplaces</Link>
                </Button>
              }
            />
          </div>

          {/* Fulfilment & Shipping Readiness */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="size-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Truck className="size-3.5" />
                </div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900">
                  Fulfilment Pipeline
                </h3>
              </div>
              <Button variant="ghost" size="sm" asChild className="text-xs h-7 px-2 text-indigo-600 hover:text-indigo-800">
                <Link href="/fulfilment/shipments">View Shipments</Link>
              </Button>
            </div>
            <EmptyState
              icon={<Truck className="size-8" />}
              title="No pending shipments"
              description="When orders are confirmed, batch picklists and courier AWB labels will be generated here for dispatch."
              action={
                <Button size="sm" variant="outline" asChild className="rounded-xl text-xs border-slate-200 bg-white hover:bg-slate-50 font-semibold shadow-2xs">
                  <Link href="/fulfilment/picklists">View Picklists</Link>
                </Button>
              }
            />
          </div>
        </div>

        {/* Section 4: Workspace Quick Launch Checklist */}
        <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-5 shadow-xs">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <CheckCircle2 className="size-4 text-emerald-600" />
                Workspace Setup Checklist
              </span>
              <p className="text-xs text-slate-500">
                Complete these recommended steps to prepare your business for automated multi-channel synchronization:
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" asChild className="h-9 text-xs rounded-xl bg-white border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold shadow-2xs">
                <Link href="/settings/business">Verify GSTIN &amp; Address</Link>
              </Button>
              <Button size="sm" variant="outline" asChild className="h-9 text-xs rounded-xl bg-white border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold shadow-2xs">
                <Link href="/products/new">Add First SKU</Link>
              </Button>
              <Button size="sm" asChild className="h-9 text-xs rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold shadow-xs">
                <Link href="/integrations">Connect Channels</Link>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
