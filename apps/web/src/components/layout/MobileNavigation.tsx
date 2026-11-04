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
import { Badge } from "@/components/ui/badge";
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
  Store,
  type LucideIcon,
} from "lucide-react";
import { WorkspaceMenu } from "./WorkspaceMenu";

interface MobileNavigationProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface MobileNavItem {
  title: string;
  href: string;
  icon: LucideIcon;
  badge?: string;
  disabled?: boolean;
}

interface MobileSection {
  title: string;
  items: MobileNavItem[];
}

const MOBILE_SECTIONS: MobileSection[] = [
  {
    title: "Main",
    items: [
      { title: "Overview", href: "/", icon: LayoutDashboard },
      { title: "Orders", href: "/orders", icon: ShoppingCart, badge: "Phase 7", disabled: true },
    ],
  },
  {
    title: "Inventory & Products",
    items: [
      { title: "Products", href: "/products", icon: Package, badge: "Phase 5", disabled: true },
      { title: "Inventory", href: "/inventory", icon: Layers, badge: "Phase 8", disabled: true },
    ],
  },
  {
    title: "Operations",
    items: [
      { title: "Shipping & Fulfilment", href: "/shipping", icon: Truck, badge: "Phase 9", disabled: true },
      { title: "Returns & RTO", href: "/returns", icon: RotateCcw, badge: "Phase 10", disabled: true },
    ],
  },
  {
    title: "Finance & Insights",
    items: [
      { title: "Settlements", href: "/settlements", icon: Receipt, badge: "Phase 11", disabled: true },
      { title: "Reports & Analytics", href: "/reports", icon: BarChart3, badge: "Phase 12", disabled: true },
    ],
  },
  {
    title: "Workspace",
    items: [
      { title: "Notifications", href: "/notifications", icon: Bell, disabled: true },
      { title: "Business Settings", href: "/settings/business", icon: Settings },
      { title: "Account Settings", href: "/settings/account", icon: User },
    ],
  },
];

export function MobileNavigation({ open, onOpenChange }: MobileNavigationProps) {
  const pathname = usePathname();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="w-72 p-0 flex flex-col bg-sidebar text-sidebar-foreground border-r border-sidebar-border/80">
        <SheetHeader className="p-4 border-b border-sidebar-border/80 text-left">
          <SheetTitle className="flex items-center gap-2.5">
            <div className="flex size-8.5 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white font-bold shadow-md shadow-blue-900/30">
              <Store className="size-4.5" />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-sm font-bold tracking-tight text-white leading-none">
                OMS Platform
              </span>
              <span className="text-[10px] text-slate-400 font-medium mt-1 uppercase tracking-wider">
                Multi-Tenant SaaS
              </span>
            </div>
          </SheetTitle>
        </SheetHeader>

        <div className="p-3 border-b border-sidebar-border/80">
          <WorkspaceMenu />
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-5 custom-scrollbar">
          {MOBILE_SECTIONS.map((section) => (
            <div key={section.title} className="space-y-1">
              <h3 className="px-2 text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                {section.title}
              </h3>
              <nav className="space-y-0.5">
                {section.items.map((item) => {
                  const isActive = pathname === item.href;
                  const Icon = item.icon;

                  if (item.disabled) {
                    return (
                      <div
                        key={item.title}
                        className="flex w-full items-center gap-2.5 font-medium text-xs rounded-xl h-9 px-2.5 text-slate-400 opacity-40 cursor-not-allowed select-none"
                      >
                        <Icon className="size-4 shrink-0" />
                        <span className="truncate flex-1 text-left">{item.title}</span>
                        {item.badge && (
                          <Badge variant="secondary" className="text-[9px] px-1.5 py-0 h-4 font-normal bg-white/10 text-slate-300 border-0">
                            {item.badge}
                          </Badge>
                        )}
                      </div>
                    );
                  }

                  return (
                    <Link
                      key={item.title}
                      href={item.href}
                      onClick={() => onOpenChange(false)}
                      className={cn(
                        "group relative flex w-full items-center gap-2.5 font-medium text-xs rounded-xl h-9 px-2.5 transition-colors cursor-pointer",
                        isActive
                          ? "bg-blue-600/15 text-white font-semibold"
                          : "text-slate-400 hover:text-white hover:bg-white/7"
                      )}
                    >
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
                      <span className="truncate flex-1 text-left">{item.title}</span>
                      {item.badge && (
                        <Badge
                          variant="secondary"
                          className="ml-auto text-[9px] px-1.5 py-0 h-4 font-normal bg-white/10 text-slate-300 border-0"
                        >
                          {item.badge}
                        </Badge>
                      )}
                    </Link>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
