"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, ExternalLink, ChevronRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface AdminHeaderProps {
  onOpenMobileNav?: () => void;
}

export function AdminHeader({ onOpenMobileNav }: AdminHeaderProps) {
  const pathname = usePathname();

  // Parse path for breadcrumb segments
  const pathParts = pathname.split("/").filter(Boolean);
  const breadcrumbItems = pathParts.map((part, index) => {
    const url = "/" + pathParts.slice(0, index + 1).join("/");
    const label = part
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    return { label, url };
  });

  return (
    <header className="h-16 border-b border-border bg-white/95 flex items-center justify-between px-3 sm:px-6 md:px-8 sticky top-0 z-20 backdrop-blur-xs select-none">
      <div className="flex items-center gap-3 min-w-0">
        {onOpenMobileNav && (
          <button
            onClick={onOpenMobileNav}
            className="md:hidden flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 transition-colors"
          >
            <Menu className="h-5 w-5" />
          </button>
        )}

        {/* Breadcrumbs */}
        <nav className="flex items-center gap-1.5 text-xs text-slate-500 font-medium overflow-hidden">
          <Link href="/admin" className="hover:text-purple-600 transition-colors font-bold text-slate-900">
            Platform Admin
          </Link>
          {breadcrumbItems.slice(1).map((item, idx) => (
            <React.Fragment key={item.url}>
              <ChevronRight className="h-3 w-3 text-slate-400 shrink-0 stroke-[2]" />
              {idx === breadcrumbItems.slice(1).length - 1 ? (
                <span className="text-slate-800 font-bold truncate">{item.label}</span>
              ) : (
                <Link href={item.url} className="hover:text-purple-600 transition-colors truncate">
                  {item.label}
                </Link>
              )}
            </React.Fragment>
          ))}
        </nav>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {/* Platform Admin context pill from ssssyber */}
        <div className="hidden min-[360px]:flex items-center gap-1.5 bg-purple-50 border border-purple-200 px-2.5 py-1 rounded-lg text-xs">
          <span className="h-2 w-2 rounded-full bg-purple-500 animate-pulse shrink-0" />
          <span className="font-bold text-purple-900 truncate">Platform Admin</span>
        </div>

        <Link
          href="/"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "text-xs h-9 rounded-xl border-slate-200 font-semibold gap-1.5 bg-white hover:bg-slate-50 shadow-2xs text-slate-700")}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          <span>Seller App</span>
        </Link>
      </div>
    </header>
  );
}
