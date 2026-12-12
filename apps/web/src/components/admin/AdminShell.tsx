"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ADMIN_NAVIGATION, AdminSidebar } from "./AdminSidebar";
import { AdminHeader } from "./AdminHeader";
import { ShellContextProvider, useShellContext } from "@/components/layout/ShellContextProvider";
import type { AppShellContextData } from "@/lib/auth/shell-context";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Toaster } from "@/components/ui/sonner";
import { ShieldCheck, User, LogOut } from "lucide-react";
import { logoutAction } from "@/actions/auth";
import { cn } from "@/lib/utils";

interface AdminShellProps {
  children: React.ReactNode;
  shellContext?: AppShellContextData;
}

export function AdminShell({ children, shellContext }: AdminShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const inheritedContext = useShellContext();
  const activeContext = shellContext ?? inheritedContext ?? undefined;

  const handleLogout = async () => {
    setMobileNavOpen(false);
    try {
      const res = await logoutAction();
      router.push(res.redirectUrl || "/login");
      router.refresh();
    } catch {
      router.push("/login");
    }
  };

  const content = (
    <div className="flex min-h-screen w-full bg-background overflow-x-clip select-auto">
      {/* Desktop Admin Sidebar */}
      <AdminSidebar
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(!collapsed)}
        shellContext={activeContext}
        className="hidden md:flex shrink-0 sticky top-0 h-screen"
      />

      {/* Mobile Admin Navigation Drawer */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          className="w-72 p-0 flex flex-col bg-sidebar text-sidebar-foreground border-r border-sidebar-border/30"
        >
          <SheetHeader className="p-4 border-b border-sidebar-border/30 text-left">
            <SheetTitle className="flex items-center gap-2.5">
              <div className="flex size-9 items-center justify-center rounded-lg bg-purple-600 text-white font-black shadow-xs">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-sm font-black tracking-tight text-white leading-tight truncate">
                  OMS Platform
                </span>
                <span className="text-[10px] text-purple-400 font-bold tracking-wider uppercase mt-0.5">
                  Platform Admin
                </span>
              </div>
            </SheetTitle>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto py-3 px-3 space-y-4 custom-scrollbar">
            {ADMIN_NAVIGATION.map((group) => (
              <div key={group.group} className="space-y-1">
                <span className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-slate-500 block">
                  {group.group}
                </span>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      item.href === "/admin"
                        ? pathname === "/admin"
                        : pathname.startsWith(item.href);

                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileNavOpen(false)}
                        className={cn(
                          "group relative flex items-center gap-3 rounded-lg text-sm font-medium px-3 py-2 transition-all",
                          isActive
                            ? "bg-purple-600/15 text-white font-semibold"
                            : "text-slate-400 hover:text-white hover:bg-sidebar-accent/50"
                        )}
                      >
                        <Icon
                          className={cn(
                            "h-4 w-4 shrink-0",
                            isActive ? "text-purple-400" : "text-slate-400 group-hover:text-white"
                          )}
                        />
                        <span className="truncate">{item.name}</span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="p-3 border-t border-sidebar-border/30 space-y-2 shrink-0">
            <Link
              href="/settings/account"
              onClick={() => setMobileNavOpen(false)}
              className="flex items-center gap-2.5 w-full rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 bg-white/5 hover:bg-white/10 transition-colors"
            >
              <User className="h-4 w-4 text-slate-400" />
              <span>Account Settings</span>
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-2.5 w-full rounded-xl px-3 py-2 text-xs font-semibold text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 transition-colors cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Administrative Work Area */}
      <div className="flex flex-1 flex-col min-w-0 overflow-x-clip">
        <AdminHeader
          onOpenMobileNav={() => setMobileNavOpen(true)}
          shellContext={activeContext}
        />
        <main className="flex-1 w-full max-w-[1550px] mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-5 sm:space-y-6 pb-8 min-w-0">
          {children}
        </main>
      </div>

      <Toaster position="top-right" closeButton theme="light" />
    </div>
  );

  if (shellContext) {
    return <ShellContextProvider value={shellContext}>{content}</ShellContextProvider>;
  }

  return content;
}
