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
  Truck,
  RotateCcw,
  Receipt,
  BarChart3,
  Bell,
  Settings,
  User,
  PanelLeftClose,
  PanelLeft,
  Store,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { WorkspaceMenu } from "./WorkspaceMenu";

interface NavItem {
  title: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  disabled?: boolean;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

const NAVIGATION_SECTIONS: NavSection[] = [
  {
    title: "Main",
    items: [
      {
        title: "Overview",
        href: "/",
        icon: LayoutDashboard,
      },
      {
        title: "Orders",
        href: "/orders",
        icon: ShoppingCart,
        badge: "Phase 7",
        disabled: true,
      },
    ],
  },
  {
    title: "Inventory & Products",
    items: [
      {
        title: "Products",
        href: "/products",
        icon: Package,
        badge: "Phase 5",
        disabled: true,
      },
      {
        title: "Inventory",
        href: "/inventory",
        icon: Layers,
        badge: "Phase 8",
        disabled: true,
      },
    ],
  },
  {
    title: "Operations",
    items: [
      {
        title: "Shipping & Fulfilment",
        href: "/shipping",
        icon: Truck,
        badge: "Phase 9",
        disabled: true,
      },
      {
        title: "Returns & RTO",
        href: "/returns",
        icon: RotateCcw,
        badge: "Phase 10",
        disabled: true,
      },
    ],
  },
  {
    title: "Finance & Insights",
    items: [
      {
        title: "Settlements",
        href: "/settlements",
        icon: Receipt,
        badge: "Phase 11",
        disabled: true,
      },
      {
        title: "Reports & Analytics",
        href: "/reports",
        icon: BarChart3,
        badge: "Phase 12",
        disabled: true,
      },
    ],
  },
  {
    title: "Workspace",
    items: [
      {
        title: "Notifications",
        href: "/notifications",
        icon: Bell,
        disabled: true,
      },
      {
        title: "Business Settings",
        href: "/settings/business",
        icon: Settings,
      },
      {
        title: "Account Settings",
        href: "/settings/account",
        icon: User,
      },
    ],
  },
];

interface AppSidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  className?: string;
}

export function AppSidebar({
  collapsed,
  onToggleCollapse,
  className,
}: AppSidebarProps) {
  const pathname = usePathname();

  return (
    <aside
      className={cn(
        "flex flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-all duration-300 ease-in-out select-none",
        collapsed ? "w-16" : "w-64",
        className
      )}
      aria-label="Application Sidebar"
    >
      {/* Branding Header */}
      <div className="flex h-16 items-center justify-between border-b border-sidebar-border px-3.5">
        <Link
          href="/"
          className={cn(
            "flex items-center gap-2.5 font-semibold transition-opacity hover:opacity-95 overflow-hidden",
            collapsed && "justify-center w-full"
          )}
        >
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white font-bold shadow-md shadow-blue-900/30">
            <Store className="size-5" />
          </div>
          {!collapsed && (
            <div className="flex flex-col min-w-0">
              <span className="text-sm font-bold tracking-tight text-white leading-none">
                OMS Platform
              </span>
              <span className="text-[10px] text-slate-400 font-medium mt-1 uppercase tracking-wider">
                Multi-Tenant SaaS
              </span>
            </div>
          )}
        </Link>
      </div>

      {/* Workspace Menu */}
      <div className="p-3 border-b border-sidebar-border/60">
        <WorkspaceMenu collapsed={collapsed} />
      </div>

      {/* Navigation Sections */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5 custom-scrollbar">
        {NAVIGATION_SECTIONS.map((section) => (
          <div key={section.title} className="space-y-1">
            {!collapsed && (
              <h2 className="px-2.5 text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                {section.title}
              </h2>
            )}
            <nav className="space-y-0.5">
              {section.items.map((item) => {
                const isActive = pathname === item.href;
                const Icon = item.icon;

                const navButton = (
                  <div
                    className={cn(
                      "group relative flex w-full items-center gap-2.5 font-medium text-xs rounded-xl transition-all h-9 select-none cursor-pointer",
                      collapsed ? "justify-center px-0 size-9" : "px-2.5",
                      isActive
                        ? "bg-blue-600/15 text-white font-semibold shadow-2xs"
                        : "text-slate-400 hover:text-white hover:bg-white/7",
                      item.disabled && "opacity-40 cursor-not-allowed hover:bg-transparent hover:text-slate-400"
                    )}
                  >
                    {/* Active vertical cobalt pill indicator */}
                    {isActive && (
                      <span
                        className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-md bg-blue-500"
                        aria-hidden="true"
                      />
                    )}

                    <Icon
                      className={cn(
                        "size-4 shrink-0 transition-colors",
                        isActive ? "text-blue-400" : "text-slate-400 group-hover:text-slate-200"
                      )}
                    />

                    {!collapsed && (
                      <span className="truncate flex-1 text-left">{item.title}</span>
                    )}

                    {!collapsed && item.badge && (
                      <Badge
                        variant="secondary"
                        className="ml-auto text-[9px] px-1.5 py-0 h-4 font-normal bg-white/10 text-slate-300 border-0"
                      >
                        {item.badge}
                      </Badge>
                    )}
                  </div>
                );

                if (collapsed) {
                  return (
                    <Tooltip key={item.title}>
                      <TooltipTrigger render={<div />}>
                        <div>
                          {item.disabled ? (
                            navButton
                          ) : (
                            <Link href={item.href}>{navButton}</Link>
                          )}
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="right" className="text-xs flex items-center gap-2">
                        <span>{item.title}</span>
                        {item.badge && (
                          <span className="text-[10px] text-muted-foreground">({item.badge})</span>
                        )}
                      </TooltipContent>
                    </Tooltip>
                  );
                }

                return (
                  <div key={item.title}>
                    {item.disabled ? (
                      navButton
                    ) : (
                      <Link href={item.href} className="block">
                        {navButton}
                      </Link>
                    )}
                  </div>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      {/* Collapse Toggle Footer */}
      <div className="border-t border-sidebar-border/80 p-2 flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          onClick={onToggleCollapse}
          className={cn(
            "w-full text-xs text-slate-400 hover:text-white hover:bg-white/7 justify-center gap-2 h-8.5 rounded-xl",
            collapsed && "px-0 size-8.5"
          )}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <PanelLeft className="size-4" />
          ) : (
            <>
              <PanelLeftClose className="size-4" />
              <span>Collapse Sidebar</span>
            </>
          )}
        </Button>
      </div>
    </aside>
  );
}
