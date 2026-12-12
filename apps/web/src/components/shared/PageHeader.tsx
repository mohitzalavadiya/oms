import React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { ChevronRight, Home } from "lucide-react";

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface PageHeaderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title: string;
  description?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  breadcrumbs?: React.ReactNode | BreadcrumbItem[];
  compact?: boolean;
}

export function PageHeader({
  title,
  description,
  badge,
  actions,
  breadcrumbs,
  compact = false,
  className,
  ...props
}: PageHeaderProps) {
  const renderBreadcrumbs = () => {
    if (!breadcrumbs) return null;

    if (Array.isArray(breadcrumbs)) {
      if (breadcrumbs.length === 0) return null;
      return (
        <nav aria-label="Breadcrumb" className="flex items-center text-[11px] sm:text-[12px] font-medium text-slate-500 min-w-0">
          <ol className="flex items-center gap-1.5 flex-wrap min-w-0">
            <li className="flex items-center shrink-0">
              <Link
                href="/"
                className="flex items-center text-slate-400 hover:text-indigo-600 transition-colors"
              >
                <Home className="h-3.5 w-3.5 stroke-[1.8]" />
                <span className="sr-only">Home</span>
              </Link>
            </li>

            {breadcrumbs.map((item, index) => {
              const isLast = index === breadcrumbs.length - 1;
              return (
                <li key={index} className="flex items-center gap-1.5 min-w-0">
                  <ChevronRight className="h-3 w-3 stroke-[2] text-slate-400 shrink-0" />
                  {isLast || !item.href ? (
                    <span
                      className="text-slate-700 font-semibold truncate max-w-[140px] sm:max-w-xs"
                      aria-current="page"
                      title={item.label}
                    >
                      {item.label}
                    </span>
                  ) : (
                    <Link
                      href={item.href}
                      className="text-slate-500 hover:text-indigo-600 transition-colors truncate max-w-[140px] sm:max-w-xs"
                      title={item.label}
                    >
                      {item.label}
                    </Link>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      );
    }

    return <div className="mb-0.5 min-w-0">{breadcrumbs}</div>;
  };

  return (
    <div
      className={cn(
        "bg-white border border-slate-200/80 rounded-2xl shadow-xs relative overflow-hidden",
        compact ? "p-2.5 sm:p-4" : "p-3.5 sm:p-6",
        className
      )}
      {...props}
    >
      {/* Top right subtle gradient overlay from ssssyber */}
      <div className="absolute top-0 right-0 w-80 h-full bg-gradient-to-l from-indigo-50/70 via-indigo-50/20 to-transparent pointer-events-none" />

      <div className={cn("flex flex-col z-10 relative min-w-0", compact ? "gap-1.5 sm:gap-2.5" : "gap-2.5 sm:gap-3")}>
        {renderBreadcrumbs()}

        <div
          className={cn(
            "min-w-0",
            compact
              ? "flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap"
              : "flex flex-col gap-3 sm:gap-3.5 sm:flex-row sm:items-center sm:justify-between"
          )}
        >
          <div className={cn("min-w-0", compact ? "space-y-0.5 flex-1" : "space-y-1")}>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1
                className={cn(
                  "font-black tracking-tight text-slate-900 break-words",
                  compact
                    ? "text-base min-[360px]:text-lg sm:text-2xl"
                    : "text-lg min-[360px]:text-xl sm:text-3xl"
                )}
              >
                {title}
              </h1>
              {badge}
            </div>
            {description && (
              <p
                className={cn(
                  "text-slate-500 max-w-2xl leading-normal",
                  compact
                    ? "text-[10px] sm:text-xs line-clamp-1 sm:line-clamp-none"
                    : "text-[11px] sm:text-sm"
                )}
              >
                {description}
              </p>
            )}
          </div>

          {actions && (
            <div
              className={cn(
                "flex items-center gap-1.5 sm:gap-2 shrink-0",
                compact ? "w-auto" : "flex-wrap self-stretch sm:self-auto w-full sm:w-auto"
              )}
            >
              {actions}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
