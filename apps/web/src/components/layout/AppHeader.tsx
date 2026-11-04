"use client";

import { useState } from "react";
import {
  Menu,
  Search,
  Bell,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import Link from "next/link";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { GlobalSearchDialog } from "./GlobalSearchDialog";

interface AppHeaderProps {
  onOpenMobileNav: () => void;
}

export function AppHeader({ onOpenMobileNav }: AppHeaderProps) {
  const [searchOpen, setSearchOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-20 flex h-16 w-full items-center justify-between border-b border-border/80 bg-white/95 px-4 sm:px-6 backdrop-blur-xs dark:bg-card/95">
        {/* Left: Mobile Menu & Context Breadcrumb */}
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={onOpenMobileNav}
            className="md:hidden size-9 text-muted-foreground hover:text-foreground rounded-xl"
            aria-label="Open mobile navigation"
          >
            <Menu className="size-5" />
          </Button>

          <Breadcrumb className="hidden sm:block">
            <BreadcrumbList className="text-xs">
              <BreadcrumbItem>
                <BreadcrumbLink href="/" className="font-semibold text-slate-600 hover:text-primary">OMS</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage className="font-bold text-foreground">Overview</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        </div>

        {/* Right: Global Search Trigger, Notifications & Status */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Global Search Button */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSearchOpen(true)}
            className="h-9 w-40 sm:w-64 justify-between text-xs text-muted-foreground bg-slate-100/70 hover:bg-slate-100 border-border/80 rounded-xl shadow-2xs dark:bg-slate-800/60"
          >
            <div className="flex items-center gap-2 truncate">
              <Search className="size-3.5 shrink-0 text-slate-500" />
              <span className="truncate">Search modules...</span>
            </div>
            <kbd className="hidden sm:inline-flex select-none items-center gap-0.5 rounded-md border border-border bg-white px-1.5 py-0.5 text-[10px] font-mono font-medium text-slate-500 dark:bg-card">
              ⌘K
            </kbd>
          </Button>

          {/* Development Environment Indicator */}
          {process.env.NODE_ENV !== "production" && (
            <Badge
              variant="outline"
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs border-emerald-500/30 bg-emerald-50 text-emerald-700 rounded-lg dark:bg-emerald-950/40 dark:border-emerald-800/40 dark:text-emerald-300"
            >
              <span className="size-1.5 rounded-full bg-emerald-600 animate-pulse" />
              Dev · Port 3002
            </Badge>
          )}

          {/* Notifications Popover */}
          <Popover>
            <PopoverTrigger
              className="relative inline-flex size-9 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer transition-colors dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Notifications"
            >
              <Bell className="size-4" />
              <span className="absolute top-2 right-2 size-2 rounded-full bg-blue-600" />
            </PopoverTrigger>

            <PopoverContent align="end" className="w-80 p-0 shadow-2xl rounded-2xl border border-border/80">
              <div className="border-b border-border/80 p-3.5 bg-slate-50/50 rounded-t-2xl dark:bg-slate-900/50">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-foreground">System Notifications</h3>
                  <Badge variant="secondary" className="text-[10px] font-medium">
                    1 Notice
                  </Badge>
                </div>
              </div>

              <div className="p-3.5 divide-y divide-border/60">
                <div className="flex items-start gap-3 py-1.5">
                  <CheckCircle2 className="size-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-foreground">
                      UI/UX Foundation Ready
                    </p>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Electric Cobalt design system and application shell active on port 3002.
                    </p>
                    <span className="text-[10px] text-muted-foreground block font-mono">
                      Phase 1.5 Milestone
                    </span>
                  </div>
                </div>
              </div>

              <div className="border-t border-border/80 p-2.5 bg-slate-50/50 rounded-b-2xl text-center dark:bg-slate-900/50">
                <span className="text-[11px] text-muted-foreground flex items-center justify-center gap-1 font-medium">
                  Notifications Module (Upcoming in Phase 2)
                  <ExternalLink className="size-3" />
                </span>
              </div>
            </PopoverContent>
          </Popover>

          {/* User Account Shortcut */}
          <Link
            href="/settings/account"
            className="inline-flex size-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-slate-100 outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer transition-colors dark:hover:bg-slate-800"
            aria-label="Account Settings"
          >
            <Avatar className="size-7.5 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 font-bold text-[11px] shadow-2xs dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-300">
              <AvatarFallback className="rounded-xl">MP</AvatarFallback>
            </Avatar>
          </Link>
        </div>
      </header>

      <GlobalSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
    </>
  );
}
