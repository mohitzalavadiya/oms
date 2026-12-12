import React from "react";
import { cn } from "@/lib/utils";

interface DetailItem {
  label: string;
  value: React.ReactNode;
  hint?: string;
  copyable?: boolean;
}

interface DetailSectionProps {
  title: string;
  description?: string;
  subtitle?: string;
  icon?: React.ComponentType<{ className?: string }>;
  items?: DetailItem[];
  actions?: React.ReactNode;
  children?: React.ReactNode;
  columns?: 1 | 2 | 3 | 4;
  className?: string;
}

export function DetailSection({
  title,
  description,
  subtitle,
  icon: Icon,
  items,
  actions,
  children,
  columns = 2,
  className,
}: DetailSectionProps) {
  const effectiveDescription = description || subtitle;
  const colClass = {
    1: "grid-cols-1",
    2: "grid-cols-1 sm:grid-cols-2",
    3: "grid-cols-1 sm:grid-cols-3",
    4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
  }[columns];

  return (
    <div className={cn("rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs", className)}>
      <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4 gap-3">
        <div className="flex items-center gap-2.5">
          {Icon && (
            <div className="h-7 w-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <Icon className="h-3.5 w-3.5" />
            </div>
          )}
          <div>
            <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
              {title}
            </h3>
            {effectiveDescription && (
              <p className="text-[11px] text-slate-500 mt-0.5">
                {effectiveDescription}
              </p>
            )}
          </div>
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>

      <div>
        {items && items.length > 0 && (
          <div className={cn("grid gap-4", colClass)}>
            {items.map((item, idx) => (
              <div key={idx} className="space-y-1">
                <span className="text-[11px] font-medium text-slate-500 block">
                  {item.label}
                </span>
                <div className="text-xs font-semibold text-slate-900">
                  {item.value}
                </div>
                {item.hint && (
                  <span className="text-[10px] text-slate-400 block">
                    {item.hint}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
