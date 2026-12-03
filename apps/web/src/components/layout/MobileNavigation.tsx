"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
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
  Menu,
  Plus,
  type LucideIcon,
} from "lucide-react";
import { WorkspaceMenu } from "./WorkspaceMenu";
import type { AppShellContextData } from "@/lib/auth/shell-context";

interface MobileNavigationProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shellContext?: AppShellContextData;
}

interface MobileNavItem {
  title: string;
  href: string;
  icon: LucideIcon;
}

interface MobileSection {
  title: string;
  items: MobileNavItem[];
}

const MOBILE_SECTIONS: MobileSection[] = [
  {
    title: "Overview",
    items: [
      { title: "Dashboard", href: "/", icon: LayoutDashboard },
    ],
  },
  {
    title: "Operations",
    items: [
      { title: "Orders", href: "/orders", icon: ShoppingCart },
    ],
  },
  {
    title: "Catalog",
    items: [
      { title: "Products", href: "/products", icon: Package },
      { title: "Inventory", href: "/inventory", icon: Layers },
      { title: "Stock Movements", href: "/inventory/movements", icon: ArrowLeftRight },
    ],
  },
  {
    title: "Fulfilment",
    items: [
      { title: "Picklists", href: "/fulfilment/picklists", icon: ClipboardList },
      { title: "Shipments", href: "/fulfilment/shipments", icon: Truck },
    ],
  },
  {
    title: "After Sales",
    items: [
      { title: "Returns", href: "/returns", icon: RotateCcw },
      { title: "RTO Management", href: "/returns/rto", icon: Undo2 },
    ],
  },
  {
    title: "Finance",
    items: [
      { title: "Settlements", href: "/finance/settlements", icon: Receipt },
      { title: "Reconciliation", href: "/finance/reconciliation", icon: Scale },
    ],
  },
  {
    title: "Insights",
    items: [
      { title: "Reports & Analytics", href: "/reports", icon: BarChart3 },
    ],
  },
  {
    title: "Integrations",
    items: [
      { title: "Marketplace Connections", href: "/integrations", icon: Store },
      { title: "Sync History", href: "/integrations/sync-history", icon: History },
    ],
  },
  {
    title: "Workspace Settings",
    items: [
      { title: "Notifications", href: "/notifications", icon: Bell },
      { title: "Business Profile", href: "/settings/business", icon: Building2 },
      { title: "Account Settings", href: "/settings/account", icon: User },
      { title: "Subscription & Billing", href: "/settings/billing", icon: CreditCard },
    ],
  },
];

export function MobileNavigation({ open, onOpenChange, shellContext }: MobileNavigationProps) {
  const pathname = usePathname();

  const checkIsActive = (href: string) => {
    if (href === "/") return pathname === "/";
    if (pathname === href) return true;
    if (pathname.startsWith(href + "/")) {
      const allHrefs = MOBILE_SECTIONS.flatMap((s) => s.items.map((i) => i.href));
      const hasMoreSpecific = allHrefs.some(
        (otherHref) =>
          otherHref !== href &&
          otherHref.startsWith(href) &&
          (pathname === otherHref || pathname.startsWith(otherHref + "/"))
      );
      return !hasMoreSpecific;
    }
    return false;
  };

  const bottomNavItems = [
    { label: "Dashboard", href: "/", icon: LayoutDashboard },
    { label: "Orders", href: "/orders", icon: ShoppingCart },
    {
      label: "New",
      href: "/products/new",
      icon: Plus,
      isCreate: true,
    },
    { label: "Inventory", href: "/inventory", icon: Layers },
    {
      label: "More",
      icon: Menu,
      onClick: () => onOpenChange(true),
    },
  ];

  return (
    <>
      {/* 1. Mobile Drawer (Slide-in Menu) */}
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="left"
          className="w-72 p-0 flex flex-col bg-sidebar text-sidebar-foreground border-r border-sidebar-border/30"
        >
          <SheetHeader className="p-4 border-b border-sidebar-border/30 text-left">
            <SheetTitle className="flex items-center gap-2.5">
              <div className="flex size-9 items-center justify-center rounded-lg bg-indigo-600 text-white font-black shadow-xs">
                <Store className="size-5" />
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-sm font-black tracking-tight text-white leading-tight">
                  OMS Platform
                </span>
                <span className="text-[10px] text-slate-400 font-medium mt-0.5 uppercase tracking-wider">
                  Order Management
                </span>
              </div>
            </SheetTitle>
          </SheetHeader>

          <div className="p-3 border-b border-sidebar-border/30">
            <WorkspaceMenu
              workspaceName={shellContext?.workspaceName ?? undefined}
              workspaceId={shellContext?.workspaceId ?? undefined}
              userName={shellContext?.userName}
            />
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-4 custom-scrollbar">
            {MOBILE_SECTIONS.map((section) => (
              <div key={section.title} className="space-y-1">
                <h3 className="px-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                  {section.title}
                </h3>
                <nav className="space-y-0.5">
                  {section.items.map((item) => {
                    const isActive = checkIsActive(item.href);
                    const Icon = item.icon;

                    return (
                      <Link
                        key={item.title}
                        href={item.href}
                        onClick={() => onOpenChange(false)}
                        className={cn(
                          "group relative flex w-full items-center gap-3 font-medium text-sm rounded-lg h-9 px-3 transition-colors cursor-pointer",
                          isActive
                            ? "bg-indigo-600/15 text-white font-semibold"
                            : "text-slate-400 hover:text-white hover:bg-sidebar-accent/50"
                        )}
                      >
                        {isActive && (
                          <span
                            className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-md bg-indigo-500"
                            aria-hidden="true"
                          />
                        )}
                        <Icon
                          className={cn(
                            "size-4 shrink-0 transition-colors",
                            isActive ? "text-indigo-400" : "text-slate-400 group-hover:text-white"
                          )}
                        />
                        <span className="truncate flex-1 text-left">{item.title}</span>
                      </Link>
                    );
                  })}
                </nav>
              </div>
            ))}
          </div>
        </SheetContent>
      </Sheet>

      {/* 2. Mobile Fixed Bottom Navigation Bar from ssssyber */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 flex h-16 items-center justify-around border-t border-border bg-white/95 px-2 backdrop-blur-md select-none">
        {bottomNavItems.map((item, idx) => {
          const Icon = item.icon;
          const isActive = item.href ? (item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)) : false;

          if (item.isCreate) {
            return (
              <Link
                key={idx}
                href={item.href || "/products/new"}
                className="flex -mt-6 h-12 w-12 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg ring-4 ring-white hover:bg-indigo-700 transition-all cursor-pointer"
                aria-label="Create item"
              >
                <Icon className="h-6 w-6 stroke-[2.5]" />
              </Link>
            );
          }

          if (item.onClick) {
            return (
              <button
                key={idx}
                onClick={item.onClick}
                className="flex flex-1 flex-col items-center justify-center py-1 text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <Icon className="h-5 w-5" />
                <span className="text-[10px] font-medium mt-1">{item.label}</span>
              </button>
            );
          }

          return (
            <Link
              key={idx}
              href={item.href || "#"}
              className={cn(
                "flex flex-1 flex-col items-center justify-center py-1 transition-colors",
                isActive ? "text-indigo-600 font-semibold" : "text-slate-500 hover:text-slate-900"
              )}
            >
              <Icon className="h-5 w-5" />
              <span className="text-[10px] font-medium mt-1">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}
