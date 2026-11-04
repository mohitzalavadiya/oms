"use client";

import { useState, useEffect } from "react";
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
  Truck,
  RotateCcw,
  Receipt,
  BarChart3,
  Settings,
  ArrowRight,
} from "lucide-react";

interface GlobalSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const MODULE_ITEMS = [
  {
    id: "overview",
    title: "Overview & Dashboard",
    category: "Main",
    icon: <LayoutDashboard className="size-4" />,
    status: "Active (Phase 1)",
    available: true,
  },
  {
    id: "orders",
    title: "Orders Management",
    category: "Main",
    icon: <ShoppingCart className="size-4" />,
    status: "Upcoming (Phase 7)",
    available: false,
  },
  {
    id: "products",
    title: "Product Catalog & SKU Mapping",
    category: "Inventory & Products",
    icon: <Package className="size-4" />,
    status: "Upcoming (Phase 5)",
    available: false,
  },
  {
    id: "inventory",
    title: "Inventory & Stock Levels",
    category: "Inventory & Products",
    icon: <Layers className="size-4" />,
    status: "Upcoming (Phase 8)",
    available: false,
  },
  {
    id: "shipping",
    title: "Shipping & Fulfilment",
    category: "Operations",
    icon: <Truck className="size-4" />,
    status: "Upcoming (Phase 9)",
    available: false,
  },
  {
    id: "returns",
    title: "Returns & RTO Tracking",
    category: "Operations",
    icon: <RotateCcw className="size-4" />,
    status: "Upcoming (Phase 10)",
    available: false,
  },
  {
    id: "settlements",
    title: "Settlements & Reconciliation",
    category: "Finance & Insights",
    icon: <Receipt className="size-4" />,
    status: "Upcoming (Phase 11)",
    available: false,
  },
  {
    id: "reports",
    title: "Reports & Analytics",
    category: "Finance & Insights",
    icon: <BarChart3 className="size-4" />,
    status: "Upcoming (Phase 12)",
    available: false,
  },
  {
    id: "business-settings",
    title: "Business Settings & Profile",
    category: "Workspace",
    icon: <Settings className="size-4" />,
    status: "Active",
    available: true,
  },
  {
    id: "account-settings",
    title: "Account Settings & Security",
    category: "Workspace",
    icon: <Settings className="size-4" />,
    status: "Active",
    available: true,
  },
];

export function GlobalSearchDialog({ open, onOpenChange }: GlobalSearchDialogProps) {
  const [query, setQuery] = useState("");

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

  const filtered = MODULE_ITEMS.filter((item) =>
    item.title.toLowerCase().includes(query.toLowerCase()) ||
    item.category.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl p-0 overflow-hidden rounded-2xl border border-border/80 bg-popover shadow-2xl">
        <DialogHeader className="sr-only">
          <DialogTitle>Search OMS Modules</DialogTitle>
        </DialogHeader>

        <div className="flex items-center gap-3 border-b border-border/80 px-4 py-3 bg-slate-50/60 dark:bg-slate-900/60">
          <Search className="size-4 text-primary shrink-0" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search OMS modules, tools, and settings... (Press ESC to close)"
            className="border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0 placeholder:text-muted-foreground"
            autoFocus
          />
          <kbd className="hidden sm:inline-flex select-none items-center gap-1 rounded-md border border-border bg-white px-1.5 py-0.5 text-[10px] font-mono font-medium text-slate-500 dark:bg-card">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 divide-y divide-border/40 custom-scrollbar">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No matching modules found for &quot;{query}&quot;.
            </div>
          ) : (
            filtered.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between rounded-xl p-2.5 transition-colors hover:bg-slate-50/90 dark:hover:bg-slate-800/60 cursor-pointer"
                onClick={() => {
                  if (item.available) {
                    onOpenChange(false);
                  }
                }}
              >
                <div className="flex items-center gap-3">
                  <div className="flex size-8 items-center justify-center rounded-xl bg-blue-50 border border-blue-200/60 text-primary dark:bg-blue-950/40 dark:border-blue-900/50">
                    {item.icon}
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-foreground">{item.title}</p>
                    <p className="text-[10px] text-muted-foreground">{item.category}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Badge
                    variant={item.available ? "default" : "secondary"}
                    className="text-[10px] font-medium"
                  >
                    {item.status}
                  </Badge>
                  {item.available && <ArrowRight className="size-3 text-muted-foreground" />}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="border-t border-border/80 px-4 py-2.5 text-[11px] text-muted-foreground bg-slate-50/50 dark:bg-slate-900/40 flex items-center justify-between">
          <span>Global Search Entry Point</span>
          <span className="font-mono">Navigation Scope: Approved OMS Architecture</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
