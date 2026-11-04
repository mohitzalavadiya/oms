"use client";

import { useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { StatCard } from "@/components/shared/StatCard";
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { cn } from "@/lib/utils";

import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";

import {
  CheckCircle2,
  RefreshCw,
  Plus,
  ShieldCheck,
  Building2,
  Palette,
  Terminal,
  SlidersHorizontal,
  KeyRound,
  ShoppingBag,
  Trash2,
} from "lucide-react";

interface AuditLogItem {
  id: string;
  timestamp: string;
  module: string;
  action: string;
  status: "Completed" | "Verified" | "Active";
  initiator: string;
}

const SAMPLE_LOGS: AuditLogItem[] = [
  {
    id: "LOG-001",
    timestamp: "2026-11-03 12:45",
    module: "UI/UX Foundation",
    action: "Initialized shadcn/ui & Tailwind v4",
    status: "Completed",
    initiator: "Architecture Specialist",
  },
  {
    id: "LOG-002",
    timestamp: "2026-11-03 12:36",
    module: "Runtime Engine",
    action: "Configured permanent port 3002",
    status: "Verified",
    initiator: "Technical Lead",
  },
  {
    id: "LOG-003",
    timestamp: "2026-11-03 12:15",
    module: "Next.js Web",
    action: "Scaffolded App Router & layout shell",
    status: "Completed",
    initiator: "Frontend Architect",
  },
  {
    id: "LOG-004",
    timestamp: "2026-11-03 12:02",
    module: "TypeScript Config",
    action: "Standardized on TS 6.0.3 (@oms/config)",
    status: "Verified",
    initiator: "Technical Lead",
  },
  {
    id: "LOG-005",
    timestamp: "2026-11-03 11:55",
    module: "Monorepo Root",
    action: "Turborepo 2.11 & npm workspace linking",
    status: "Completed",
    initiator: "Monorepo Engineer",
  },
  {
    id: "LOG-006",
    timestamp: "2026-11-03 11:48",
    module: "Project Context",
    action: "Initialized PROJECT_MASTER_CONTEXT.md",
    status: "Active",
    initiator: "Technical Lead",
  },
];

export default function Home() {
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [selectedLogIds, setSelectedLogIds] = useState<(string | number)[]>([]);
  const [sortColumn, setSortColumn] = useState<string>("timestamp");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [tableLoading, setTableLoading] = useState<boolean>(false);
  const [tableEmpty, setTableEmpty] = useState<boolean>(false);

  // Form interactive demo states
  const [demoSwitch, setDemoSwitch] = useState<boolean>(true);
  const [demoCheckbox, setDemoCheckbox] = useState<boolean>(true);
  const [demoInput, setDemoInput] = useState<string>("Surat Central Warehouse");

  const tableColumns: DataTableColumn<AuditLogItem>[] = [
    {
      id: "id",
      header: "Log ID",
      accessorKey: "id",
      className: "font-mono text-xs font-semibold",
    },
    {
      id: "timestamp",
      header: "Timestamp",
      accessorKey: "timestamp",
      sortable: true,
      className: "text-muted-foreground font-mono text-xs",
    },
    {
      id: "module",
      header: "System Module",
      accessorKey: "module",
      sortable: true,
      className: "font-medium",
    },
    {
      id: "action",
      header: "Operation Action",
      accessorKey: "action",
      className: "text-muted-foreground",
    },
    {
      id: "status",
      header: "Status",
      cell: (item) => (
        <Badge
          variant="outline"
          className="text-[11px] font-medium border-emerald-500/30 bg-emerald-50 text-emerald-700"
        >
          {item.status}
        </Badge>
      ),
    },
    {
      id: "initiator",
      header: "Operator",
      accessorKey: "initiator",
      className: "text-xs text-muted-foreground",
    },
  ];

  const handleSort = (columnId: string) => {
    if (sortColumn === columnId) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortColumn(columnId);
      setSortDir("asc");
    }
  };

  const sortedData = [...SAMPLE_LOGS].sort((a, b) => {
    const aVal = String(a[sortColumn as keyof AuditLogItem] ?? "");
    const bVal = String(b[sortColumn as keyof AuditLogItem] ?? "");
    return sortDir === "asc" ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
  });

  const displayedData = tableEmpty ? [] : sortedData.slice((currentPage - 1) * 3, currentPage * 3);

  return (
    <AppShell>
      <ContentContainer size="lg">
        {/* Page Header */}
        <PageHeader
          title="Workspace Overview"
          description="Centralized multi-channel e-commerce operations hub for Surat Merchant Hub. Managing integrations, inventory buffers, and unified order processing."
          badge={
            <Badge
              variant="outline"
              className="border-emerald-500/40 bg-emerald-50 text-emerald-700 font-medium px-2.5 py-0.5"
            >
              Phase 1.5 Active
            </Badge>
          }
          actions={
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  toast.info("System Status Refreshed", {
                    description: "All foundation services operating normally on port 3002.",
                  });
                }}
                className="cursor-pointer"
              >
                <RefreshCw className="size-3.5 mr-1.5" />
                Refresh Status
              </Button>

              <Dialog open={connectDialogOpen} onOpenChange={setConnectDialogOpen}>
                <DialogTrigger
                  className={cn(buttonVariants({ size: "sm" }), "cursor-pointer shadow-xs")}
                >
                  <Plus className="size-3.5 mr-1.5" />
                  Connect Marketplace
                </DialogTrigger>
                <DialogContent className="max-w-md rounded-2xl">
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                      <ShoppingBag className="size-5 text-primary" />
                      Connect Marketplace Channel
                    </DialogTitle>
                    <DialogDescription className="text-xs text-muted-foreground mt-1">
                      Marketplace synchronization (Amazon, Flipkart, Meesho, Myntra) is scheduled for implementation in Phase 6.
                    </DialogDescription>
                  </DialogHeader>

                  <div className="space-y-3 py-3">
                    <div className="rounded-xl border border-border bg-muted/30 p-3 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="size-8 rounded-lg bg-orange-50 border border-orange-200 text-orange-700 flex items-center justify-center font-bold text-xs">
                          AZ
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-foreground">Amazon SP-API</p>
                          <p className="text-[11px] text-muted-foreground">Selling Partner API Protocol</p>
                        </div>
                      </div>
                      <Badge variant="secondary" className="text-[10px]">Phase 6</Badge>
                    </div>

                    <div className="rounded-xl border border-border bg-muted/30 p-3 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="size-8 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold text-xs">
                          FK
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-foreground">Flipkart Seller API</p>
                          <p className="text-[11px] text-muted-foreground">Order & Label Protocol</p>
                        </div>
                      </div>
                      <Badge variant="secondary" className="text-[10px]">Phase 6</Badge>
                    </div>

                    <div className="rounded-xl border border-border bg-muted/30 p-3 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="size-8 rounded-lg bg-pink-50 border border-pink-200 text-pink-700 flex items-center justify-center font-bold text-xs">
                          MS
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-foreground">Meesho Supplier API</p>
                          <p className="text-[11px] text-muted-foreground">RTO & Catalog Sync Layer</p>
                        </div>
                      </div>
                      <Badge variant="secondary" className="text-[10px]">Phase 6</Badge>
                    </div>
                  </div>

                  <DialogFooter>
                    <Button variant="outline" size="sm" onClick={() => setConnectDialogOpen(false)}>
                      Close
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </>
          }
        />

        {/* Foundation Stat Cards */}
        <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="System Metrics">
          <StatCard
            title="Active Channels"
            value="0"
            description="4 Approved: Amazon, Flipkart, Meesho, Myntra"
            icon={<ShoppingBag className="size-4" />}
            badge={<Badge variant="secondary" className="text-[10px]">Roadmap</Badge>}
          />
          <StatCard
            title="Workspace Scope"
            value="Single Hub"
            description="Surat Merchant Hub · ws_surat_01"
            icon={<Building2 className="size-4" />}
            badge={<Badge variant="outline" className="text-[10px] text-emerald-700 border-emerald-500/30">1:1 Scope</Badge>}
          />
          <StatCard
            title="Design System"
            value="shadcn / Light"
            description="24 reusable accessible UI primitives"
            icon={<Palette className="size-4" />}
            badge={<Badge variant="secondary" className="text-[10px]">Tailwind v4</Badge>}
          />
          <StatCard
            title="Runtime Engine"
            value="Port 3002"
            description="Turborepo 2.11 · Next.js 16 (App Router)"
            icon={<Terminal className="size-4" />}
            badge={<Badge variant="outline" className="text-[10px] text-emerald-700 border-emerald-500/30">Verified</Badge>}
          />
        </section>

        {/* Interactive Foundation Showcase Tabs */}
        <div className="mt-8">
          <Tabs defaultValue="overview" className="space-y-6">
            <TabsList className="bg-muted/60 p-1 border border-border/60 rounded-xl">
              <TabsTrigger value="overview" className="text-xs font-medium px-3.5 py-1.5 rounded-lg">
                System Overview
              </TabsTrigger>
              <TabsTrigger value="components" className="text-xs font-medium px-3.5 py-1.5 rounded-lg">
                UI Primitives Showcase
              </TabsTrigger>
              <TabsTrigger value="datatable" className="text-xs font-medium px-3.5 py-1.5 rounded-lg">
                Data Table Foundation
              </TabsTrigger>
              <TabsTrigger value="forms" className="text-xs font-medium px-3.5 py-1.5 rounded-lg">
                Forms & Overlays
              </TabsTrigger>
            </TabsList>

            {/* Tab 1: System Overview */}
            <TabsContent value="overview" className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <Card className="lg:col-span-2 border-border shadow-xs">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <ShieldCheck className="size-4 text-emerald-600" />
                      Phase 1 Architecture Status
                    </CardTitle>
                    <CardDescription className="text-xs text-muted-foreground">
                      Progressive implementation verified against the single master context document.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="rounded-xl border border-border/70 p-3.5 flex items-center justify-between bg-card">
                      <div className="flex items-center gap-3">
                        <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
                        <div>
                          <p className="text-xs font-semibold text-foreground">Phase 1.1 — Workspace Inspection</p>
                          <p className="text-[11px] text-muted-foreground">Clean repository, Node.js v22.15.0 & npm 10.9.2 verified.</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-700 bg-emerald-50">Completed</Badge>
                    </div>

                    <div className="rounded-xl border border-border/70 p-3.5 flex items-center justify-between bg-card">
                      <div className="flex items-center gap-3">
                        <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
                        <div>
                          <p className="text-xs font-semibold text-foreground">Phase 1.2 — Monorepo Configuration</p>
                          <p className="text-[11px] text-muted-foreground">Turborepo v2.11, npm workspaces, .gitignore established.</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-700 bg-emerald-50">Completed</Badge>
                    </div>

                    <div className="rounded-xl border border-border/70 p-3.5 flex items-center justify-between bg-card">
                      <div className="flex items-center gap-3">
                        <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
                        <div>
                          <p className="text-xs font-semibold text-foreground">Phase 1.3 — Shared TypeScript Preset</p>
                          <p className="text-[11px] text-muted-foreground">@oms/config package targeting ES2022 and Bundler resolution.</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-700 bg-emerald-50">Completed</Badge>
                    </div>

                    <div className="rounded-xl border border-border/70 p-3.5 flex items-center justify-between bg-card">
                      <div className="flex items-center gap-3">
                        <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
                        <div>
                          <p className="text-xs font-semibold text-foreground">Phase 1.4 — Next.js Web App Foundation</p>
                          <p className="text-[11px] text-muted-foreground">Next.js 16 App Router, React 19, TS 6.0.3, port 3002 verified.</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-700 bg-emerald-50">Completed</Badge>
                    </div>

                    <div className="rounded-xl border border-border/70 p-3.5 flex items-center justify-between bg-primary/5 border-primary/20">
                      <div className="flex items-center gap-3">
                        <div className="size-2 rounded-full bg-primary animate-pulse" />
                        <div>
                          <p className="text-xs font-semibold text-foreground">Phase 1.5 — Design System & Shell</p>
                          <p className="text-[11px] text-muted-foreground">shadcn primitives, light theme, accessible sidebar & header.</p>
                        </div>
                      </div>
                      <Badge variant="default" className="text-[10px]">Active</Badge>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-border shadow-xs">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <KeyRound className="size-4 text-primary" />
                      Role & Tenancy Rules
                    </CardTitle>
                    <CardDescription className="text-xs text-muted-foreground">
                      Locked governance policies approved for initial launch.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3.5 text-xs">
                    <div className="p-3 rounded-xl border border-border bg-muted/20 space-y-1.5">
                      <p className="font-semibold text-foreground">Two Approved Roles Only</p>
                      <p className="text-muted-foreground leading-relaxed">
                        1. <strong>Platform Admin:</strong> Manually provisioned; no public signup.
                      </p>
                      <p className="text-muted-foreground leading-relaxed">
                        2. <strong>Business Owner:</strong> Full control over their business workspace.
                      </p>
                    </div>

                    <div className="p-3 rounded-xl border border-border bg-muted/20 space-y-1.5">
                      <p className="font-semibold text-foreground">Initial 1:1 Workspace Rule</p>
                      <p className="text-muted-foreground leading-relaxed">
                        Exactly one workspace per Business Owner initially. No staff roles or multiple locations in initial scope.
                      </p>
                    </div>

                    <div className="p-3 rounded-xl border border-border bg-muted/20 space-y-1.5">
                      <p className="font-semibold text-foreground">Permanent Port 3002</p>
                      <p className="text-muted-foreground leading-relaxed">
                        Configured at root and workspace levels. No silent fallback to port 3000.
                      </p>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            {/* Tab 2: UI Primitives Showcase */}
            <TabsContent value="components" className="space-y-6">
              <Card className="border-border shadow-xs">
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Palette className="size-4 text-primary" />
                    shadcn/ui Interactive Primitives
                  </CardTitle>
                  <CardDescription className="text-xs text-muted-foreground">
                    All primitives installed in apps/web/src/components/ui/ conforming to Tailwind CSS v4 design tokens.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  {/* Buttons */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      Button Variants & Sizes
                    </h4>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button variant="default" size="sm">Default</Button>
                      <Button variant="secondary" size="sm">Secondary</Button>
                      <Button variant="outline" size="sm">Outline</Button>
                      <Button variant="ghost" size="sm">Ghost</Button>
                      <Button variant="destructive" size="sm">Destructive</Button>
                      <Button variant="link" size="sm">Link Action</Button>
                      <Button variant="default" size="xs">Extra Small (xs)</Button>
                      <Button variant="default" size="lg">Large (lg)</Button>
                      <Tooltip>
                        <TooltipTrigger
                          className={cn(buttonVariants({ variant: "outline", size: "icon" }), "cursor-pointer")}
                          aria-label="Quick Action"
                        >
                          <Plus className="size-4" />
                        </TooltipTrigger>
                        <TooltipContent>Add item tooltip</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>

                  {/* Badges */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      Badge Variants
                    </h4>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="default">Default Badge</Badge>
                      <Badge variant="secondary">Secondary Badge</Badge>
                      <Badge variant="outline">Outline Badge</Badge>
                      <Badge variant="destructive">Destructive Badge</Badge>
                      <Badge variant="outline" className="border-emerald-500/40 bg-emerald-50 text-emerald-700">
                        Success Status
                      </Badge>
                      <Badge variant="outline" className="border-amber-500/40 bg-amber-50 text-amber-700">
                        Warning Status
                      </Badge>
                      <Badge variant="outline" className="border-blue-500/40 bg-blue-50 text-blue-700">
                        Info Status
                      </Badge>
                    </div>
                  </div>

                  {/* Toast Feedback */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      Notification & Toast Triggers (Sonner)
                    </h4>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => toast.success("Order Synced Successfully", { description: "Inventory synchronized across Amazon and Flipkart." })}
                      >
                        Trigger Success Toast
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => toast.error("Sync Connection Timeout", { description: "Meesho gateway did not respond within 5000ms." })}
                      >
                        Trigger Error Toast
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => toast.warning("Low Stock Threshold Alert", { description: "SKU-TXT-001 has dropped below 5 units." })}
                      >
                        Trigger Warning Toast
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => toast.info("New System Update Ready", { description: "Phase 1.5 Design System active on port 3002." })}
                      >
                        Trigger Info Toast
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            {/* Tab 3: Data Table Foundation */}
            <TabsContent value="datatable" className="space-y-6">
              <Card className="border-border shadow-xs">
                <CardHeader>
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <CardTitle className="text-base flex items-center gap-2">
                        <SlidersHorizontal className="size-4 text-primary" />
                        Reusable DataTable Foundation
                      </CardTitle>
                      <CardDescription className="text-xs text-muted-foreground mt-0.5">
                        Interactive table component supporting sorting, checkbox selection, pagination, loading, and action menus.
                      </CardDescription>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => setTableLoading(!tableLoading)}
                      >
                        Toggle Loading State
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => setTableEmpty(!tableEmpty)}
                      >
                        Toggle Empty State
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <DataTable<AuditLogItem>
                    columns={tableColumns}
                    data={displayedData}
                    keyExtractor={(item) => item.id}
                    selectable
                    selectedIds={selectedLogIds}
                    onSelectionChange={setSelectedLogIds}
                    sortColumn={sortColumn}
                    sortDirection={sortDir}
                    onSort={handleSort}
                    isLoading={tableLoading}
                    pagination={{
                      currentPage: currentPage,
                      totalPages: Math.ceil(SAMPLE_LOGS.length / 3),
                      totalItems: SAMPLE_LOGS.length,
                      pageSize: 3,
                      onPageChange: setCurrentPage,
                    }}
                    actions={(item) => [
                      {
                        label: "View Details",
                        onClick: () => toast.info(`Viewing ${item.id}`, { description: item.action }),
                      },
                      {
                        label: "Copy Reference",
                        onClick: () => toast.success(`Copied ID ${item.id}`),
                      },
                      {
                        label: "Archive Record",
                        destructive: true,
                        onClick: () => toast.error(`Archived ${item.id}`),
                      },
                    ]}
                  />

                  {selectedLogIds.length > 0 && (
                    <div className="mt-3 rounded-lg border border-border bg-muted/30 p-2.5 flex items-center justify-between text-xs text-foreground">
                      <span>Selected {selectedLogIds.length} records</span>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setSelectedLogIds([])}
                      >
                        Clear Selection
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            {/* Tab 4: Forms & Overlays */}
            <TabsContent value="forms" className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Form Elements */}
                <Card className="border-border shadow-xs">
                  <CardHeader>
                    <CardTitle className="text-base">Form Controls Foundation</CardTitle>
                    <CardDescription className="text-xs text-muted-foreground">
                      Accessible inputs with labels, required flags, helper texts, and validation wrappers.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <FormFieldWrapper
                      id="input-warehouse"
                      label="Primary Dispatch Center"
                      required
                      helperText="Default location for carrier label manifest generation."
                    >
                      <Input
                        id="input-warehouse"
                        value={demoInput}
                        onChange={(e) => setDemoInput(e.target.value)}
                        placeholder="e.g. Surat Hub A"
                      />
                    </FormFieldWrapper>

                    <FormFieldWrapper
                      id="select-channel"
                      label="Default Marketplace Channel"
                      required
                      helperText="Channel to route unassigned orders to."
                    >
                      <Select defaultValue="amazon">
                        <SelectTrigger id="select-channel">
                          <SelectValue placeholder="Select marketplace" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="amazon">Amazon India (SP-API)</SelectItem>
                          <SelectItem value="flipkart">Flipkart Seller Hub</SelectItem>
                          <SelectItem value="meesho">Meesho Supplier Portal</SelectItem>
                          <SelectItem value="myntra">Myntra Partner Portal</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormFieldWrapper>

                    <FormFieldWrapper
                      id="input-notes"
                      label="Dispatch Instructions / Memo"
                      helperText="Optional notes displayed on packing slips."
                    >
                      <Textarea
                        id="input-notes"
                        placeholder="e.g., Handle fragile apparel packages with care..."
                        rows={3}
                      />
                    </FormFieldWrapper>

                    <div className="pt-2 border-t border-border flex items-center justify-between">
                      <div className="space-y-0.5">
                        <Label htmlFor="switch-auto-sync" className="text-xs font-medium text-foreground">
                          Auto-Sync Inventory Buffers
                        </Label>
                        <p className="text-[11px] text-muted-foreground">
                          Immediately deduct stock on order placement across all channels.
                        </p>
                      </div>
                      <Switch
                        id="switch-auto-sync"
                        checked={demoSwitch}
                        onCheckedChange={setDemoSwitch}
                      />
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <Checkbox
                        id="check-alerts"
                        checked={demoCheckbox}
                        onCheckedChange={(checked) => setDemoCheckbox(!!checked)}
                      />
                      <Label htmlFor="check-alerts" className="text-xs font-normal text-foreground">
                        Send low-stock warning notifications to Business Owner email
                      </Label>
                    </div>
                  </CardContent>
                </Card>

                {/* Accessible Dialogs & Overlays */}
                <Card className="border-border shadow-xs">
                  <CardHeader>
                    <CardTitle className="text-base">Dialogs & Overlays</CardTitle>
                    <CardDescription className="text-xs text-muted-foreground">
                      Accessible modal confirmation dialogs. Zero window.confirm() or alert() calls.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-5">
                    <div className="rounded-xl border border-border/80 bg-muted/20 p-4 space-y-3">
                      <p className="text-xs font-semibold text-foreground">Destructive Action Confirmation</p>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        Accessible confirmation dialog with keyboard trap and focus restoration.
                      </p>

                      <AlertDialog>
                        <AlertDialogTrigger
                          className={cn(buttonVariants({ variant: "destructive", size: "sm" }), "cursor-pointer")}
                        >
                          <Trash2 className="size-3.5 mr-1.5" />
                          Simulate Disconnect Channel
                        </AlertDialogTrigger>
                        <AlertDialogContent className="max-w-md rounded-2xl">
                          <AlertDialogHeader>
                            <AlertDialogTitle>Disconnect Marketplace Channel?</AlertDialogTitle>
                            <AlertDialogDescription className="text-xs text-muted-foreground">
                              This will halt all real-time order polling and inventory synchronization. This action can be reconnected later.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction
                              onClick={() => toast.error("Channel Disconnected", { description: "Sync stopped." })}
                              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                            >
                              Confirm Disconnect
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>

                    {/* State Presentation Showcases */}
                    <div className="space-y-3">
                      <p className="text-xs font-semibold text-foreground">Pattern States Preview</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="rounded-xl border border-border p-3 text-center bg-card">
                          <p className="text-[11px] font-semibold text-foreground mb-1">Standard Empty State</p>
                          <EmptyState
                            title="No Orders Pending"
                            description="All marketplace orders have been fulfilled."
                            className="p-4"
                          />
                        </div>
                        <div className="rounded-xl border border-border p-3 text-center bg-card">
                          <p className="text-[11px] font-semibold text-foreground mb-1">Standard Error State</p>
                          <ErrorState
                            title="Channel Error"
                            message="API key expired on Amazon portal."
                            onRetry={() => toast.info("Retrying connection...")}
                            className="p-4"
                          />
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
