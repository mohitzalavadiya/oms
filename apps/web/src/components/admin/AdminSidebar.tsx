"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  Sliders,
  Activity,
  Cpu,
  FileText,
  Settings,
  LayoutDashboard,
  LogOut,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface AdminSidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  className?: string;
}

const ADMIN_NAVIGATION = [
  {
    group: "Platform Overview",
    items: [
      { name: "Admin Dashboard", href: "/admin", icon: LayoutDashboard },
      { name: "Businesses & Tenants", href: "/admin/businesses", icon: Building2 },
    ],
  },
  {
    group: "Infrastructure & Health",
    items: [
      { name: "Marketplace Health", href: "/admin/marketplaces", icon: Activity },
      { name: "Background Jobs & Sync", href: "/admin/jobs", icon: Cpu },
    ],
  },
  {
    group: "Governance & Config",
    items: [
      { name: "Plans & Features", href: "/admin/plans", icon: Sliders },
      { name: "Platform Audit Logs", href: "/admin/audit-logs", icon: FileText },
      { name: "Platform Settings", href: "/admin/settings", icon: Settings },
    ],
  },
];

export function AdminSidebar({
  collapsed,
  onToggleCollapse,
  className = "",
}: AdminSidebarProps) {
  const pathname = usePathname();

  return (
    <TooltipProvider delay={0}>
      <aside
        className={cn(
          "bg-sidebar text-sidebar-foreground flex flex-col border-r border-sidebar-border/30 transition-all duration-300 select-none z-30",
          collapsed ? "w-[72px]" : "w-[256px]",
          className
        )}
      >
        {/* Brand Header */}
        <div className="h-16 border-b border-sidebar-border/30 flex items-center justify-between px-4">
          <Link href="/admin" className="flex items-center gap-2.5 overflow-hidden">
            <div className="size-9 rounded-lg bg-purple-600 flex items-center justify-center text-white font-black shrink-0 shadow-xs">
              <ShieldCheck className="h-5 w-5" />
            </div>
            {!collapsed && (
              <div className="flex flex-col min-w-0">
                <span className="font-black text-white tracking-tight text-sm leading-tight truncate">
                  OMS Platform
                </span>
                <span className="text-[10px] text-purple-400 font-bold tracking-wider uppercase mt-0.5">
                  Platform Admin
                </span>
              </div>
            )}
          </Link>
          <button
            onClick={onToggleCollapse}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-sidebar-accent/50 transition-colors cursor-pointer"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        {/* Navigation Groups */}
        <div className="flex-1 overflow-y-auto py-3 px-3 space-y-4 custom-scrollbar">
          {ADMIN_NAVIGATION.map((group) => (
            <div key={group.group} className="space-y-1">
              {!collapsed && (
                <span className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-slate-500 block">
                  {group.group}
                </span>
              )}
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    item.href === "/admin"
                      ? pathname === "/admin"
                      : pathname.startsWith(item.href);

                  const linkContent = (
                    <Link
                      href={item.href}
                      className={cn(
                        "group relative flex items-center gap-3 rounded-lg text-sm font-medium transition-all",
                        isActive
                          ? "bg-purple-600/15 text-white font-semibold"
                          : "text-slate-400 hover:text-white hover:bg-sidebar-accent/50",
                        collapsed ? "justify-center px-0 h-10 w-10 mx-auto" : "px-3 py-2"
                      )}
                    >
                      {isActive && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-md bg-purple-500"
                          aria-hidden="true"
                        />
                      )}
                      <Icon
                        className={cn(
                          "h-5 w-5 shrink-0 transition-colors",
                          isActive ? "text-purple-400" : "text-slate-400 group-hover:text-white"
                        )}
                      />
                      {!collapsed && <span className="truncate">{item.name}</span>}
                    </Link>
                  );

                  if (collapsed) {
                    return (
                      <Tooltip key={item.href}>
                        <TooltipTrigger render={<div />}>{linkContent}</TooltipTrigger>
                        <TooltipContent side="right" className="bg-slate-900 border border-slate-800 text-white px-2.5 py-1 text-xs rounded-md shadow-md">
                          {item.name}
                        </TooltipContent>
                      </Tooltip>
                    );
                  }

                  return <div key={item.href}>{linkContent}</div>;
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Bottom Footer: Switch to Business App */}
        <div className="p-3 border-t border-sidebar-border/30 shrink-0">
          {collapsed ? (
            <Tooltip>
              <TooltipTrigger render={<div />}>
                <Link
                  href="/"
                  className="flex items-center justify-center size-9 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white transition-colors mx-auto"
                >
                  <LogOut className="h-4 w-4" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">Back to Business App</TooltipContent>
            </Tooltip>
          ) : (
            <Link
              href="/"
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "w-full bg-white/5 hover:bg-white/10 text-slate-200 border-white/10 justify-start text-xs rounded-xl h-9 font-semibold"
              )}
            >
              <LogOut className="mr-2 h-4 w-4 rotate-180" />
              <span>Back to Business App</span>
            </Link>
          )}
        </div>
      </aside>
    </TooltipProvider>
  );
}
