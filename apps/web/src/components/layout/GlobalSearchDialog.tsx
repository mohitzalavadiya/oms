"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Search,
  LayoutDashboard,
  ShoppingCart,
  Package,
  Layers,
  ArrowLeftRight,
  ClipboardList,
  Truck,
  RotateCcw,
  Undo2,
  Receipt,
  Scale,
  BarChart3,
  Store,
  History,
  Bell,
  Building2,
  User,
  CreditCard,
  Shield,
  ArrowRight,
} from "lucide-react";

interface GlobalSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface SearchModuleItem {
  id: string;
  title: string;
  href: string;
  category: string;
  icon: React.ReactNode;
  description: string;
}

const SEARCH_MODULES: SearchModuleItem[] = [
  // Overview
  {
    id: "dashboard",
    title: "Dashboard Overview",
    href: "/",
    category: "Overview",
    icon: <LayoutDashboard className="size-4" />,
    description: "Centralized SaaS dashboard and onboarding summary",
  },
  // Operations
  {
    id: "orders",
    title: "Orders Management",
    href: "/orders",
    category: "Operations",
    icon: <ShoppingCart className="size-4" />,
    description: "Multi-channel orders across Amazon, Flipkart, Meesho",
  },
  // Catalog
  {
    id: "products",
    title: "Products & SKU Catalog",
    href: "/products",
    category: "Catalog",
    icon: <Package className="size-4" />,
    description: "Centralized product catalog and marketplace SKU mappings",
  },
  {
    id: "products-new",
    title: "Create New Product",
    href: "/products/new",
    category: "Catalog",
    icon: <Package className="size-4" />,
    description: "Add new product SKU with pricing and HSN codes",
  },
  {
    id: "inventory",
    title: "Inventory & Stock Levels",
    href: "/inventory",
    category: "Catalog",
    icon: <Layers className="size-4" />,
    description: "Multi-channel stock synchronization and alerts",
  },
  {
    id: "stock-movements",
    title: "Stock Movement History",
    href: "/inventory/movements",
    category: "Catalog",
    icon: <ArrowLeftRight className="size-4" />,
    description: "Audit trail of order dispatches, returns, and adjustments",
  },
  // Fulfilment
  {
    id: "picklists",
    title: "Picklists & Batch Picking",
    href: "/fulfilment/picklists",
    category: "Fulfilment",
    icon: <ClipboardList className="size-4" />,
    description: "Batch picking lists and barcode verification",
  },
  {
    id: "shipments",
    title: "Shipments & Dispatch",
    href: "/fulfilment/shipments",
    category: "Fulfilment",
    icon: <Truck className="size-4" />,
    description: "Courier tracking, AWB generation, and manifests",
  },
  // After Sales
  {
    id: "returns",
    title: "Returns & Reverse Logistics",
    href: "/returns",
    category: "After Sales",
    icon: <RotateCcw className="size-4" />,
    description: "Customer return processing and inspection grading",
  },
  {
    id: "rto",
    title: "Return to Origin (RTO)",
    href: "/returns/rto",
    category: "After Sales",
    icon: <Undo2 className="size-4" />,
    description: "High-risk pincode tracking and undelivered COD orders",
  },
  // Finance
  {
    id: "settlements",
    title: "Marketplace Settlements",
    href: "/finance/settlements",
    category: "Finance",
    icon: <Receipt className="size-4" />,
    description: "Net payout reconciliation and fee breakdown",
  },
  {
    id: "reconciliation",
    title: "Payment Reconciliation",
    href: "/finance/reconciliation",
    category: "Finance",
    icon: <Scale className="size-4" />,
    description: "Overcharge detection and dispute management",
  },
  // Insights
  {
    id: "reports",
    title: "Reports & Analytics",
    href: "/reports",
    category: "Insights",
    icon: <BarChart3 className="size-4" />,
    description: "Sales, profit, tax, and courier performance analytics",
  },
  // Integrations
  {
    id: "integrations",
    title: "Marketplace Connections",
    href: "/integrations",
    category: "Integrations",
    icon: <Store className="size-4" />,
    description: "Amazon, Flipkart, and Meesho seller account setup",
  },
  {
    id: "sync-history",
    title: "Sync History Log",
    href: "/integrations/sync-history",
    category: "Integrations",
    icon: <History className="size-4" />,
    description: "Audit trail of catalog pushes and order fetches",
  },
  // Workspace Settings
  {
    id: "notifications",
    title: "Notifications Center",
    href: "/notifications",
    category: "Settings",
    icon: <Bell className="size-4" />,
    description: "System updates, marketplace alerts, and stock warnings",
  },
  {
    id: "business-profile",
    title: "Business Profile & GSTIN",
    href: "/settings/business",
    category: "Settings",
    icon: <Building2 className="size-4" />,
    description: "Legal entity, address, GSTIN, and operational defaults",
  },
  {
    id: "account-settings",
    title: "Account Settings & Security",
    href: "/settings/account",
    category: "Settings",
    icon: <User className="size-4" />,
    description: "Personal details, credentials, and session management",
  },
  {
    id: "billing",
    title: "Subscription & Billing",
    href: "/settings/billing",
    category: "Settings",
    icon: <CreditCard className="size-4" />,
    description: "Plan limits, invoices, and payment methods",
  },
  // Platform Admin
  {
    id: "admin",
    title: "Platform Admin Console",
    href: "/admin",
    category: "Platform Admin",
    icon: <Shield className="size-4" />,
    description: "SaaS tenant governance and platform health",
  },
];

export function GlobalSearchDialog({ open, onOpenChange }: GlobalSearchDialogProps) {
  const [query, setQuery] = useState("");
  const router = useRouter();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange]);

  const filtered = SEARCH_MODULES.filter(
    (item) =>
      item.title.toLowerCase().includes(query.toLowerCase()) ||
      item.category.toLowerCase().includes(query.toLowerCase()) ||
      item.description.toLowerCase().includes(query.toLowerCase())
  );

  const handleSelect = (href: string) => {
    onOpenChange(false);
    router.push(href);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl p-0 overflow-hidden rounded-xl border border-border bg-popover shadow-xl">
        <DialogHeader className="sr-only">
          <DialogTitle>Search OMS Modules</DialogTitle>
        </DialogHeader>

        <div className="flex items-center gap-3 border-b border-border px-4 py-3 bg-muted/30">
          <Search className="size-4 text-primary shrink-0" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search all modules, operations, settings... (Press ESC to close)"
            className="border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0 placeholder:text-muted-foreground"
            autoFocus
          />
          <kbd className="hidden sm:inline-flex select-none items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-mono font-medium text-muted-foreground">
            ESC
          </kbd>
        </div>

        <div className="max-h-96 overflow-y-auto p-2 divide-y divide-border/40 custom-scrollbar">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No matching modules found for &quot;{query}&quot;.
            </div>
          ) : (
            filtered.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between rounded-md p-2 transition-colors hover:bg-accent/60 cursor-pointer group"
                onClick={() => handleSelect(item.href)}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex size-7.5 items-center justify-center rounded-md bg-primary/10 border border-primary/20 text-primary shrink-0">
                    {item.icon}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                      {item.title}
                    </p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {item.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 ml-3">
                  <Badge variant="secondary" className="text-[10px] font-normal">
                    {item.category}
                  </Badge>
                  <ArrowRight className="size-3 text-muted-foreground group-hover:text-primary transition-transform group-hover:translate-x-0.5" />
                </div>
              </div>
            ))
          )}
        </div>

        <div className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground bg-muted/20 flex items-center justify-between">
          <span>Global Navigation</span>
          <span className="font-mono text-[10px]">OMS Operational Grid</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
