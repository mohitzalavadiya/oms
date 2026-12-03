"use client";

"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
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
  User,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { logoutAction } from "@/actions/auth";
import type { AppShellContextData } from "@/lib/auth/shell-context";

interface AdminSidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  shellContext?: AppShellContextData;
  className?: string;
}

export const ADMIN_NAVIGATION = [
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
  shellContext,
  className = "",
}: AdminSidebarProps) {
  const pathname = usePathname();
  const router = useRouter();

  const handleLogout = async () => {
    try {
      const res = await logoutAction();
      router.push(res.redirectUrl || "/login");
      router.refresh();
    } catch {
      router.push("/login");
    }
  };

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
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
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

        {/* Bottom Footer: Admin Account & Sign Out */}
        <div className="p-3 border-t border-sidebar-border/30 space-y-1.5 shrink-0">
          {!collapsed && shellContext?.userEmail && (
            <div className="px-2 py-1 text-[10px] text-slate-400 truncate">
              {shellContext.userEmail}
            </div>
          )}
          {collapsed ? (
            <>
              <Tooltip>
                <TooltipTrigger render={<div />}>
                  <Link
                    href="/settings/account"
                    aria-label="Account Settings"
                    className="flex items-center justify-center size-9 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white transition-colors mx-auto"
                  >
                    <User className="h-4 w-4" />
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="right">Account Settings</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger render={<div />}>
                  <button
                    type="button"
                    onClick={handleLogout}
                    aria-label="Sign Out"
                    className="flex items-center justify-center size-9 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 hover:text-rose-200 transition-colors mx-auto cursor-pointer"
                  >
                    <LogOut className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">Sign Out</TooltipContent>
              </Tooltip>
            </>
          ) : (
            <>
              <Link
                href="/settings/account"
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "w-full bg-white/5 hover:bg-white/10 text-slate-200 border-white/10 justify-start text-xs rounded-xl h-9 font-semibold"
                )}
              >
                <User className="mr-2 h-4 w-4" />
                <span>Account Settings</span>
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "w-full bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 border-rose-500/20 justify-start text-xs rounded-xl h-9 font-semibold cursor-pointer"
                )}
              >
                <LogOut className="mr-2 h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </>
          )}
        </div>
      </aside>
    </TooltipProvider>
  );
}
