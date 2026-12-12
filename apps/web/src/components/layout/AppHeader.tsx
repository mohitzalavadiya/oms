"use client";

import { useState } from "react";
import {
  Menu,
  Search,
  Bell,
  ExternalLink,
  Building2,
  Store,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import Link from "next/link";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { GlobalSearchDialog } from "./GlobalSearchDialog";
import { useShellContext } from "./ShellContextProvider";
import { getInitials } from "@/lib/auth/shell-context";

interface AppHeaderProps {
  onOpenMobileNav: () => void;
  onToggleSidebar?: () => void;
  workspaceName?: string;
  userName?: string;
}

export function AppHeader({
  onOpenMobileNav,
  onToggleSidebar,
  workspaceName,
  userName,
}: AppHeaderProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const shellContext = useShellContext();
  const resolvedWorkspaceName =
    workspaceName || shellContext?.workspaceName || "Merchant Workspace";
  const resolvedUserName = userName || shellContext?.userName;
  const initials = getInitials(resolvedUserName, "OM");

  return (
    <>
      <header className="sticky top-0 z-20 flex h-16 w-full items-center justify-between border-b border-border bg-white/95 px-2.5 sm:px-4 md:px-8 backdrop-blur-xs select-none gap-2">
        {/* Left: Hamburger & Brand Context */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          {/* Mobile Hamburger menu Button */}
          <button
            onClick={onOpenMobileNav}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 md:hidden cursor-pointer shrink-0"
            aria-label="Open mobile menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          {/* Desktop Sidebar Toggle Button */}
          {onToggleSidebar && (
            <button
              onClick={onToggleSidebar}
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer shrink-0"
              aria-label="Toggle sidebar"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}

          {/* Brand & Workspace Context Indicator from ssssyber */}
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <Link
              href="/"
              className="flex items-center gap-2 font-bold tracking-tight text-slate-900 select-none shrink-0"
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white shrink-0">
                <Store className="h-4 w-4" />
              </div>
              <span className="text-sm font-black hidden sm:inline">OMS Precision</span>
            </Link>

            {/* Workspace Context Pill */}
            <div className="hidden min-[360px]:flex items-center gap-1.5 bg-indigo-50/80 border border-indigo-200/80 px-2 sm:px-2.5 py-1 rounded-lg text-xs shrink min-w-0">
              <Building2 className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
              <span className="font-bold text-indigo-900 truncate max-w-[110px] sm:max-w-[220px]">
                {resolvedWorkspaceName}
              </span>
              <span className="text-[10px] text-indigo-600 font-mono font-semibold hidden md:inline shrink-0">
                Active
              </span>
            </div>
          </div>
        </div>

        {/* Right: Global Search Trigger, Notifications & User Avatar */}
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          {/* Global Search Button */}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Search modules"
            className="flex h-9 w-36 sm:w-56 lg:w-72 items-center justify-between rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-xs text-slate-500 hover:bg-slate-100/80 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 truncate">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="truncate">Search modules...</span>
            </div>
            <kbd className="hidden sm:inline-flex select-none items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-mono font-medium text-slate-500 shadow-2xs">
              ⌘K
            </kbd>
          </button>

          <div className="h-4 w-px bg-slate-200 hidden sm:block" />

          {/* Notifications Popover */}
          <Popover>
            <PopoverTrigger
              className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer transition-colors"
              aria-label="Notifications"
            >
              <Bell className="h-4 w-4" />
            </PopoverTrigger>

            <PopoverContent align="end" className="w-80 p-0 shadow-xl rounded-2xl border border-slate-200/90 bg-white/95 backdrop-blur-md">
              <div className="border-b border-slate-100 p-3.5 bg-slate-50/50 rounded-t-2xl">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-900">System Notifications</h3>
                  <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-200 font-bold rounded-full">
                    0 Unread
                  </Badge>
                </div>
              </div>

              <div className="p-4 text-center">
                <p className="text-xs font-semibold text-slate-800">
                  No unread notifications
                </p>
                <p className="text-[11px] text-slate-500 mt-1 leading-normal">
                  Alerts for low-stock thresholds, dispatch deadlines, and payouts will appear here.
                </p>
              </div>

              <div className="border-t border-slate-100 p-2.5 bg-slate-50/50 rounded-b-2xl text-center">
                <Link
                  href="/notifications"
                  className="text-[11px] text-indigo-600 hover:text-indigo-800 flex items-center justify-center gap-1 font-bold"
                >
                  View All Notifications
                  <ExternalLink className="size-3" />
                </Link>
              </div>
            </PopoverContent>
          </Popover>

          {/* User Account Shortcut */}
          <Link
            href="/settings/account"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer transition-colors"
            aria-label="Account Settings"
          >
            <Avatar className="size-7 rounded-lg bg-indigo-600 text-white font-bold text-[11px]">
              <AvatarFallback className="rounded-lg bg-indigo-600 text-white">{initials}</AvatarFallback>
            </Avatar>
          </Link>
        </div>
      </header>

      <GlobalSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
    </>
  );
}
