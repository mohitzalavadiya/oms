import React from "react";
import { cn } from "@/lib/utils";
import { ArrowUpRight } from "lucide-react";

export interface StatCardProps extends React.HTMLAttributes<HTMLDivElement> {
  title: string;
  value: React.ReactNode;
  description?: string;
  icon?: React.ReactNode | React.ComponentType<{ className?: string }>;
  badge?: React.ReactNode;
  change?: string;
  trend?: "up" | "down" | "neutral" | string;
}

export function StatCard({
  title,
  value,
  description,
  icon,
  badge,
  change,
  trend,
  className,
  ...props
}: StatCardProps) {
  const renderIcon = () => {
    if (!icon) return null;
    if (React.isValidElement(icon)) return icon;
    if (typeof icon === "function") {
      const IconComponent = icon as React.ComponentType<{ className?: string }>;
      return <IconComponent className="h-3.5 w-3.5" />;
    }
    if (typeof icon === "object" && icon !== null && "render" in icon) {
      const IconComponent = icon as unknown as React.ComponentType<{ className?: string }>;
      return <IconComponent className="h-3.5 w-3.5" />;
    }
    return null;
  };

  return (
    <div
      className={cn(
        "group relative flex flex-col justify-between p-3.5 sm:p-4 bg-white rounded-2xl border border-slate-200/80 shadow-2xs hover:shadow-sm hover:border-indigo-400 hover:-translate-y-0.5 transition-all duration-200 ease-out overflow-hidden",
        className
      )}
      {...props}
    >
      {/* Top accent hover gradient from ssssyber */}
      <div className="absolute top-0 left-4 right-4 h-0.5 bg-gradient-to-r from-indigo-500 to-indigo-600 rounded-t opacity-0 group-hover:opacity-100 transition-opacity" />

      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider truncate">
            {title}
          </span>
          {icon && (
            <div className="h-7 w-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              {renderIcon()}
            </div>
          )}
        </div>

        <div className="mt-1.5 flex items-baseline gap-2 flex-wrap">
          <div className="text-lg sm:text-2xl font-black text-slate-900 tracking-tight tabular-nums whitespace-nowrap truncate font-mono">
            {value}
          </div>
          {badge}
        </div>
      </div>

      {(description || change) && (
        <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-100 mt-2">
          <div className="flex items-center gap-1.5 truncate">
            {change && (
              <span
                className={cn(
                  "font-bold tabular-nums font-mono px-1 py-0.2 rounded text-[10px]",
                  trend === "down"
                    ? "text-rose-700 bg-rose-50"
                    : "text-emerald-700 bg-emerald-50"
                )}
              >
                {change}
              </span>
            )}
            {description && <span className="truncate">{description}</span>}
          </div>
          <ArrowUpRight className="h-3 w-3 text-indigo-600 opacity-0 group-hover:opacity-100 shrink-0 transition-opacity" />
        </div>
      )}
    </div>
  );
}
