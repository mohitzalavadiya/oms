"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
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
  PanelLeftClose,
  PanelLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { WorkspaceMenu } from "./WorkspaceMenu";
import type { AppShellContextData } from "@/lib/auth/shell-context";

export interface NavItem {
  title: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAVIGATION_SECTIONS: NavSection[] = [
  {
    title: "Overview",
    items: [
      {
        title: "Dashboard",
        href: "/",
        icon: LayoutDashboard,
      },
    ],
  },
  {
    title: "Operations",
    items: [
      {
        title: "Orders",
        href: "/orders",
        icon: ShoppingCart,
      },
    ],
  },
  {
    title: "Catalog",
    items: [
      {
        title: "Products",
        href: "/products",
        icon: Package,
      },
      {
        title: "Inventory",
        href: "/inventory",
        icon: Layers,
      },
      {
        title: "Stock Movements",
        href: "/inventory/movements",
        icon: ArrowLeftRight,
      },
    ],
  },
  {
    title: "Fulfilment",
    items: [
      {
        title: "Picklists",
        href: "/fulfilment/picklists",
        icon: ClipboardList,
      },
      {
        title: "Shipments",
        href: "/fulfilment/shipments",
        icon: Truck,
      },
    ],
  },
  {
    title: "After Sales",
    items: [
      {
        title: "Returns",
        href: "/returns",
        icon: RotateCcw,
      },
      {
        title: "QC Inspections",
        href: "/returns/qc",
        icon: ClipboardList,
      },
      {
        title: "Refunds",
        href: "/returns/refunds",
        icon: Receipt,
      },
      {
        title: "RTO Management",
        href: "/returns/rto",
        icon: Undo2,
      },
    ],
  },
  {
    title: "Finance",
    items: [
      {
        title: "Settlements",
        href: "/finance/settlements",
        icon: Receipt,
      },
      {
        title: "Reconciliation",
        href: "/finance/reconciliation",
        icon: Scale,
      },
    ],
  },
  {
    title: "Insights",
    items: [
      {
        title: "Reports & Analytics",
        href: "/reports",
        icon: BarChart3,
      },
    ],
  },
  {
    title: "Integrations",
    items: [
      {
        title: "Marketplace Connections",
        href: "/integrations",
        icon: Store,
      },
      {
        title: "Sync History",
        href: "/integrations/sync-history",
        icon: History,
      },
    ],
  },
  {
    title: "Workspace Settings",
    items: [
      {
        title: "Notifications",
        href: "/notifications",
        icon: Bell,
      },
      {
        title: "Business Profile",
        href: "/settings/business",
        icon: Building2,
      },
      {
        title: "Account Settings",
        href: "/settings/account",
        icon: User,
      },
      {
        title: "Subscription & Billing",
        href: "/settings/billing",
        icon: CreditCard,
      },
    ],
  },
];

interface AppSidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  shellContext?: AppShellContextData;
  className?: string;
}

export function AppSidebar({
  collapsed,
  onToggleCollapse,
  shellContext,
  className,
}: AppSidebarProps) {
  const pathname = usePathname();

  // Helper to determine if a route is active
  const checkIsActive = (href: string) => {
    if (href === "/") {
      return pathname === "/";
    }
    if (pathname === href) {
      return true;
    }
    // Check if subpath, unless a more specific sibling route in navigation matches
    if (pathname.startsWith(href + "/")) {
      const allHrefs = NAVIGATION_SECTIONS.flatMap((s) => s.items.map((i) => i.href));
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

  return (
    <TooltipProvider delay={0}>
      <aside
        className={cn(
          "flex flex-col border-r border-sidebar-border/30 bg-sidebar text-sidebar-foreground transition-all duration-300 ease-in-out select-none",
          collapsed ? "w-[72px]" : "w-[256px]",
          className
        )}
        aria-label="Application Sidebar"
      >
        {/* Branding Header */}
        <div className="flex h-16 items-center justify-between border-b border-sidebar-border/30 px-4">
          <Link
            href="/"
            className={cn(
              "flex items-center gap-2.5 font-bold tracking-tight text-white transition-opacity hover:opacity-95 overflow-hidden",
              collapsed && "justify-center w-full"
            )}
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white font-black text-base shadow-xs">
              <Store className="h-5 w-5" />
            </div>
            {!collapsed && (
              <div className="flex flex-col min-w-0">
                <span className="text-sm font-black tracking-tight text-white leading-tight">
                  OMS Platform
                </span>
                <span className="text-[10px] text-slate-400 font-medium mt-0.5 uppercase tracking-wider">
                  Order Management
                </span>
              </div>
            )}
          </Link>
        </div>

        {/* Workspace Menu */}
        <div className="p-3 border-b border-sidebar-border/30">
          <WorkspaceMenu
            collapsed={collapsed}
            workspaceName={shellContext?.workspaceName ?? undefined}
            workspaceId={shellContext?.workspaceId ?? undefined}
            userName={shellContext?.userName}
          />
        </div>

        {/* Navigation Sections */}
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-4 custom-scrollbar">
          {NAVIGATION_SECTIONS.map((section) => (
            <div key={section.title} className="space-y-1">
              {!collapsed && (
                <h2 className="px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                  {section.title}
                </h2>
              )}
              <nav className="space-y-0.5">
                {section.items.map((item) => {
                  const isActive = checkIsActive(item.href);
                  const Icon = item.icon;

                  const navContent = (
                    <div
                      className={cn(
                        "group relative flex w-full items-center gap-3 text-sm font-medium rounded-lg transition-all select-none cursor-pointer",
                        collapsed ? "justify-center px-0 h-10 w-10 mx-auto" : "px-3 py-2",
                        isActive
                          ? "bg-indigo-600/10 text-white font-semibold"
                          : "text-slate-400 hover:text-white hover:bg-sidebar-accent/50"
                      )}
                    >
                      {/* Active state vertical outline indicator from ssssyber */}
                      {isActive && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-md bg-indigo-500"
                          aria-hidden="true"
                        />
                      )}

                      <Icon
                        className={cn(
                          "h-5 w-5 shrink-0 transition-colors",
                          isActive
                            ? "text-indigo-400"
                            : "text-slate-400 group-hover:text-white"
                        )}
                      />

                      {!collapsed && (
                        <span className="truncate flex-1 text-left">{item.title}</span>
                      )}

                      {!collapsed && item.badge && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded font-bold shrink-0 leading-none bg-indigo-500/15 text-indigo-400">
                          {item.badge}
                        </span>
                      )}
                    </div>
                  );

                  if (collapsed) {
                    return (
                      <Tooltip key={item.title}>
                        <TooltipTrigger render={<div />}>
                          <Link href={item.href} className="block">
                            {navContent}
                          </Link>
                        </TooltipTrigger>
                        <TooltipContent
                          side="right"
                          className="bg-slate-900 border border-slate-800 text-white px-2.5 py-1 text-xs rounded-md shadow-md"
                        >
                          <span>{item.title}</span>
                        </TooltipContent>
                      </Tooltip>
                    );
                  }

                  return (
                    <Link key={item.title} href={item.href} className="block">
                      {navContent}
                    </Link>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>

        {/* Collapse Toggle Footer */}
        <div className="border-t border-sidebar-border/30 p-3 shrink-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={onToggleCollapse}
            className={cn(
              "w-full text-xs text-slate-400 hover:text-white hover:bg-sidebar-accent/50 justify-center gap-2 h-9 rounded-lg cursor-pointer transition-colors",
              collapsed && "px-0 h-9 w-9 mx-auto"
            )}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <PanelLeft className="h-4 w-4" />
            ) : (
              <>
                <PanelLeftClose className="h-4 w-4" />
                <span>Collapse Sidebar</span>
              </>
            )}
          </Button>
        </div>
      </aside>
    </TooltipProvider>
  );
}
