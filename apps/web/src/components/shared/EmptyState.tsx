import React from "react";
import { cn } from "@/lib/utils";
import { Inbox, type LucideIcon } from "lucide-react";

export interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
  icon?: React.ReactNode | LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
  actionText?: string;
  onAction?: () => void;
}

export function EmptyState({
  icon = Inbox,
  title,
  description,
  action,
  actionText,
  onAction,
  className,
  ...props
}: EmptyStateProps) {
  const renderIcon = () => {
    if (!icon) return <Inbox className="h-6 w-6 stroke-[1.5]" />;
    if (React.isValidElement(icon)) return icon;
    if (typeof icon === "function") {
      const IconComp = icon as LucideIcon;
      return <IconComp className="h-6 w-6 stroke-[1.5]" />;
    }
    return <Inbox className="h-6 w-6 stroke-[1.5]" />;
  };

  return (
    <div
      className={cn(
        "flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-white p-8 text-center animate-in fade-in duration-200",
        className
      )}
      {...props}
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500 mb-3.5">
        {renderIcon()}
      </div>
      <h3 className="text-sm font-semibold text-slate-900 mb-1">{title}</h3>
      <p className="text-xs text-slate-500 max-w-sm leading-relaxed mb-4">
        {description}
      </p>
      {action && <div>{action}</div>}
      {actionText && onAction && (
        <button
          onClick={onAction}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 shadow-2xs transition-colors cursor-pointer"
        >
          {actionText}
        </button>
      )}
    </div>
  );
}
